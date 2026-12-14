import { useEffect, useMemo, useRef } from 'react'
import { defineHostQuery, useHostQuery } from '../../query/host-query'
import type { HostQueryTarget } from '../../query/host-query-key'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY } from '../../../../src/shared/agent-launch/contracts/agent-launch-runtime-capability'
import { chatProgramInstalled } from '../../../../src/shared/agent-launch/picker/agent-launch-picker-rows'
import { AGENT_SESSION_PHONE_AVAILABILITY_RUNTIME_CAPABILITY } from '../../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../src/shared/execution-host/execution-host'
import {
  normalizeGlobalWindowsRuntimeDefault,
  normalizeProjectRuntimePreference,
  type LocalWindowsRuntimePreference
} from '../../../../src/shared/execution-host/project-runtime-preference'
import { parseWslUncPath } from '../../../../src/shared/file-access/wsl-paths'
import {
  findFolderWorkspaceCandidateRepos,
  resolveFolderWorkspaceHost
} from '../../../../src/shared/folder-workspaces/folder-workspace-execution-host'
import { projectMatchesRepo } from '../../../../src/shared/project/project-repo-match'
import { useRouteRelaysCapability } from '../../worktree/execution-hosts/workspace-server-context'
import { isFloatingWorkspaceWorktreeId } from '../floating-workspace'
import {
  mobileStructuredAgentAvailabilityFeed,
  useMobileStructuredAgentAvailability
} from '../native-chat/agent-session/mobile-structured-agent-availability-feed'
import { supportsMobileExistingAgentLaunch } from './mobile-existing-agent-launch'
import type { MobileRuntimeRepoSummary } from './mobile-runtime-repo-operations'
import {
  newTabFolderProjectGroupListRead,
  newTabFolderRepoListRead,
  newTabFolderWorkspaceListRead,
  newTabProjectListRead
} from './mobile-new-tab-folder-host-operations'

const WINDOWS_DRIVE_PATH_PATTERN = /^[a-zA-Z]:[\\/]/

export function isWindowsDrivePath(path: string | null | undefined): boolean {
  return typeof path === 'string' && WINDOWS_DRIVE_PATH_PATTERN.test(path)
}

export function windowsGlobalWslDefaultOf(settings: unknown): boolean {
  if (!settings || typeof settings !== 'object' || !('localWindowsRuntimeDefault' in settings)) {
    return false
  }
  return normalizeGlobalWindowsRuntimeDefault(settings.localWindowsRuntimeDefault).kind === 'wsl'
}

function windowsPreferenceRunsOnHost(
  preference: LocalWindowsRuntimePreference,
  globalWslDefault: boolean
): boolean {
  if (preference.kind === 'wsl') {
    return false
  }
  return preference.kind === 'windows-host' || !globalWslDefault
}

type WorkspaceNativeCheckInput = {
  repoId: string | null
  globalWslDefault: boolean
}

// Verifies folder host ownership and Windows-drive WSL runtime preference before merging host chat availability.
export const workspaceNativeForChatAvailabilityQuery = defineHostQuery({
  family: 'workspace.nativeForChatAvailability',
  staleTime: 60_000,
  signal: { events: ['reposChanged'] },
  retry: false,
  fetch: async (client, target, input: WorkspaceNativeCheckInput) => {
    const worktreeId = target.worktree ?? ''
    if (!worktreeId.startsWith('folder:')) {
      if (!input.repoId) {
        return !input.globalWslDefault
      }
      const projects = newTabProjectListRead.interpret(await newTabProjectListRead.request(client))
      const project = projects.find((entry) => projectMatchesRepo(entry, input.repoId!))
      return windowsPreferenceRunsOnHost(
        normalizeProjectRuntimePreference(project?.localWindowsRuntimePreference),
        input.globalWslDefault
      )
    }
    const [folders, groups, repos] = await Promise.all([
      newTabFolderWorkspaceListRead.request(client),
      newTabFolderProjectGroupListRead.request(client),
      newTabFolderRepoListRead.request(client)
    ])
    const catalog = {
      folderWorkspaces: newTabFolderWorkspaceListRead.interpret(folders),
      projectGroups: newTabFolderProjectGroupListRead.interpret(groups),
      repos: newTabFolderRepoListRead.interpret(repos)
    }
    const folderId = worktreeId.slice('folder:'.length)
    const matching = catalog.folderWorkspaces.filter((workspace) => workspace.id === folderId)
    if (matching.length !== 1 || parseWslUncPath(matching[0].folderPath) !== null) {
      return false
    }
    if (resolveFolderWorkspaceHost(catalog, folderId).kind !== 'local') {
      return false
    }
    if (!isWindowsDrivePath(matching[0].folderPath)) {
      return true
    }
    const projects = newTabProjectListRead.interpret(await newTabProjectListRead.request(client))
    const localRepos = findFolderWorkspaceCandidateRepos(
      {
        ...catalog,
        repos: catalog.repos.filter(
          (repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
        )
      },
      folderId
    )
    // Repo-less Windows-drive folders run on the Windows host, matching resolveFolderWorkspace.
    if (localRepos.length === 0) {
      return true
    }
    const preferences = localRepos.map((repo) =>
      normalizeProjectRuntimePreference(
        projects.find((project) => projectMatchesRepo(project, repo.id))
          ?.localWindowsRuntimePreference
      )
    )
    const [first] = preferences
    const runsWith = (p: LocalWindowsRuntimePreference) =>
      p.kind === 'wsl' ? `wsl:${p.distro}` : p.kind
    const agreed =
      first.kind !== 'inherit-global' &&
      preferences.every((preference) => runsWith(preference) === runsWith(first))
    return windowsPreferenceRunsOnHost(
      agreed ? first : { kind: 'inherit-global' },
      input.globalWslDefault
    )
  }
})

export function useMobileNewTabChatAvailability(args: {
  client: RpcClient | null
  connected: boolean
  open: boolean
  hostId: string
  hostCapabilities: readonly string[] | null | undefined
  structuredHost: boolean
  allowChatOnly: boolean
  worktreeId: string
  target: HostQueryTarget
  detectedReady: boolean
  detectionSettled: boolean
  detectedRepo: MobileRuntimeRepoSummary | null
  detectionError: boolean
  settingsData: unknown
  hasSettings: boolean
  onWakeRelayedHost: () => void
}): { availableChatAgents: string[] | undefined; waiting: boolean } {
  const { client, connected, open, target, detectedRepo, onWakeRelayedHost } = args
  const availabilityRelayed = useRouteRelaysCapability(
    AGENT_SESSION_PHONE_AVAILABILITY_RUNTIME_CAPABILITY
  )
  const isFolderWorkspace = args.worktreeId.startsWith('folder:')
  const worktreeSeparator = args.worktreeId.indexOf('::')
  const worktreePath = worktreeSeparator !== -1 ? args.worktreeId.slice(worktreeSeparator + 2) : ''
  const repoIsNonNative =
    (!isFolderWorkspace && !isFloatingWorkspaceWorktreeId(args.worktreeId) && !detectedRepo) ||
    Boolean(detectedRepo?.connectionId?.trim()) ||
    detectedRepo?.executionHostId?.startsWith('ssh:') === true ||
    detectedRepo?.executionHostId?.startsWith('runtime:') === true ||
    (typeof detectedRepo?.path === 'string' && parseWslUncPath(detectedRepo.path) !== null) ||
    (worktreePath !== '' && parseWslUncPath(worktreePath) !== null)
  const needsWindowsRuntimeCheck =
    !isFolderWorkspace &&
    (isWindowsDrivePath(detectedRepo?.path) || isWindowsDrivePath(worktreePath))
  const needsWorkspaceNativeCheck = isFolderWorkspace || needsWindowsRuntimeCheck
  // settings.get is read from the paired desktop, so a relayed Windows server's global default is unknown (fail closed).
  const globalWslDefault =
    target.exec.startsWith('runtime:') || windowsGlobalWslDefaultOf(args.settingsData)
  const supportsChatOnlyAvailability =
    args.allowChatOnly &&
    args.structuredHost &&
    args.hostCapabilities?.includes(AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY) === true &&
    args.hostCapabilities?.includes(AGENT_SESSION_PHONE_AVAILABILITY_RUNTIME_CAPABILITY) === true &&
    availabilityRelayed &&
    supportsMobileExistingAgentLaunch(args.hostCapabilities)
  const workspaceNativeCheckEnabled =
    connected &&
    open &&
    needsWorkspaceNativeCheck &&
    supportsChatOnlyAvailability &&
    !args.detectionError &&
    args.detectedReady &&
    args.hasSettings &&
    !target.exec.startsWith('ssh:') &&
    !repoIsNonNative
  const workspaceNativeInput = useMemo(
    () => ({ repoId: detectedRepo?.id ?? null, globalWslDefault }),
    [detectedRepo?.id, globalWslDefault]
  )
  const workspaceNative = useHostQuery(
    workspaceNativeForChatAvailabilityQuery,
    { hostId: args.hostId, client },
    target,
    workspaceNativeInput,
    { enabled: workspaceNativeCheckEnabled }
  )
  const canUseAvailability =
    supportsChatOnlyAvailability &&
    !args.detectionError &&
    args.detectedReady &&
    !target.exec.startsWith('ssh:') &&
    !repoIsNonNative &&
    (!needsWorkspaceNativeCheck || workspaceNative.data === true)
  // Wait for detection (and any open-triggered refresh/wake) so idle-stopped WSL hosts wake first and non-native workspaces never subscribe.
  const availabilityEnabled = connected && open && canUseAvailability && args.detectionSettled
  const availability = useMobileStructuredAgentAvailability(client, availabilityEnabled)
  // If a relayed WSL host idle-stopped while detection stayed cached, one user-opened probe wakes it; disabling while fetching re-subscribes on settle.
  const relayedWakeRetriedRef = useRef(false)
  useEffect(() => {
    if (!open) {
      relayedWakeRetriedRef.current = false
      return
    }
    if (
      !client ||
      !availabilityEnabled ||
      !target.exec.startsWith('runtime:') ||
      availability.state !== 'unavailable' ||
      relayedWakeRetriedRef.current ||
      !mobileStructuredAgentAvailabilityFeed(client).canReopen()
    ) {
      return
    }
    relayedWakeRetriedRef.current = true
    onWakeRelayedHost()
  }, [availability.state, availabilityEnabled, client, onWakeRelayedHost, open, target.exec])
  const availableChatAgents = useMemo(() => {
    if (!canUseAvailability || availability.state !== 'received') {
      return undefined
    }
    const agents: string[] = []
    for (const entry of availability.byAgent.values()) {
      if (entry.state !== 'refused' && chatProgramInstalled(entry.chatProgram ?? 'unlearned')) {
        agents.push(entry.agent)
      }
    }
    return agents
  }, [availability, canUseAvailability])
  const waiting =
    (workspaceNativeCheckEnabled && workspaceNative.isLoading) ||
    (canUseAvailability && (!args.detectionSettled || availability.state === 'pending'))
  return { availableChatAgents, waiting }
}
