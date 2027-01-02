import { useEffect, useMemo, useRef } from 'react'
import { defineHostQuery, useHostQuery } from '../../query/host-query'
import type { HostQueryTarget } from '../../query/host-query-key'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY } from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import { chatProgramInstalled } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import { AGENT_SESSION_PHONE_AVAILABILITY_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import {
  normalizeGlobalWindowsRuntimeDefault,
  normalizeProjectRuntimePreference,
  type LocalWindowsRuntimePreference
} from '#shared/execution-host/project-runtime-preference'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import {
  findFolderWorkspaceCandidateRepos,
  resolveFolderWorkspaceHost
} from '#shared/folder-workspaces/folder-workspace-execution-host'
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

function isWindowsDrivePath(path: string | null | undefined): boolean {
  return typeof path === 'string' && WINDOWS_DRIVE_PATH_PATTERN.test(path)
}

function windowsGlobalWslDefaultOf(settings: unknown): boolean {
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

const NO_INPUT = {}
const catalogFreshness = {
  staleTime: 60_000,
  signal: { events: ['reposChanged'] },
  retry: false
} as const

const projectPreferencesQuery = defineHostQuery({
  family: 'agents.projectPreferences',
  ...catalogFreshness,
  fetch: async (client) => {
    const projects = newTabProjectListRead.interpret(
      await newTabProjectListRead.request(client, { deferInlineIcons: true })
    )
    const byRepo = new Map<string, LocalWindowsRuntimePreference>()
    for (const project of projects) {
      const preference = normalizeProjectRuntimePreference(project.localWindowsRuntimePreference)
      // Preserve the first projectMatchesRepo match, including source repo aliases.
      for (const id of [project.id, ...project.sourceRepoIds]) {
        if (!byRepo.has(id)) {
          byRepo.set(id, preference)
        }
      }
    }
    return byRepo
  }
})

const folderCatalogQuery = defineHostQuery({
  family: 'agents.folderCatalog',
  ...catalogFreshness,
  fetch: async (client) => {
    const [folders, groups, repos] = await Promise.all([
      newTabFolderWorkspaceListRead.request(client),
      newTabFolderProjectGroupListRead.request(client),
      newTabFolderRepoListRead.request(client, { deferInlineIcons: true })
    ])
    return {
      folderWorkspaces: newTabFolderWorkspaceListRead.interpret(folders),
      projectGroups: newTabFolderProjectGroupListRead.interpret(groups),
      repos: newTabFolderRepoListRead.interpret(repos)
    }
  }
})

type FolderCatalog = Awaited<ReturnType<typeof folderCatalogQuery.fetch>>

// A warm reopen can reuse ownership and candidate repos until the catalog changes.
const folderChecks = new WeakMap<FolderCatalog, Map<string, boolean | string[]>>()

function folderRuntimeCheck(catalog: FolderCatalog, folderId: string): boolean | string[] {
  let checks = folderChecks.get(catalog)
  if (!checks) {
    checks = new Map()
    folderChecks.set(catalog, checks)
  }
  const cached = checks.get(folderId)
  if (cached !== undefined) {
    return cached
  }
  const result = resolveFolderRuntime(catalog, folderId)
  checks.set(folderId, result)
  return result
}

function resolveFolderRuntime(catalog: FolderCatalog, folderId: string): boolean | string[] {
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
  return localRepos.length === 0 || localRepos.map((repo) => repo.id)
}

function runsOnHost(
  repoIds: string[],
  byRepo: ReadonlyMap<string, LocalWindowsRuntimePreference>,
  globalWslDefault: boolean
): boolean {
  const preferences = repoIds.map((id) => byRepo.get(id) ?? { kind: 'inherit-global' as const })
  const [first] = preferences
  const runsWith = (p: LocalWindowsRuntimePreference) =>
    p.kind === 'wsl' ? `wsl:${p.distro}` : p.kind
  const agreed =
    first.kind !== 'inherit-global' &&
    preferences.every((preference) => runsWith(preference) === runsWith(first))
  return windowsPreferenceRunsOnHost(agreed ? first : { kind: 'inherit-global' }, globalWslDefault)
}

function worktreePathOf(worktreeId: string): string {
  const separator = worktreeId.indexOf('::')
  return separator !== -1 ? worktreeId.slice(separator + 2) : ''
}

/** True when agents here run over SSH, on another server or in WSL, or when a missing repo leaves that unknown. */
function isRepoUnknownOrElsewhere(
  worktreeId: string,
  repo: MobileRuntimeRepoSummary | null
): boolean {
  if (!repo && !worktreeId.startsWith('folder:') && !isFloatingWorkspaceWorktreeId(worktreeId)) {
    return true
  }
  return (
    Boolean(repo?.connectionId?.trim()) ||
    repo?.executionHostId?.startsWith('ssh:') === true ||
    repo?.executionHostId?.startsWith('runtime:') === true ||
    (typeof repo?.path === 'string' && parseWslUncPath(repo.path) !== null) ||
    parseWslUncPath(worktreePathOf(worktreeId)) !== null
  )
}

/** A relayed WSL host can idle-stop while detection stays cached; one probe per opening wakes it, and its settling re-subscribes. */
function useWakeRelayedHostOnce(args: {
  client: RpcClient | null
  open: boolean
  exec: string
  availabilityEnabled: boolean
  availabilityState: ReturnType<typeof useMobileStructuredAgentAvailability>['state']
  onWakeRelayedHost: () => void
}): void {
  const { client, open, exec, availabilityEnabled, availabilityState, onWakeRelayedHost } = args
  const triedRef = useRef(false)
  useEffect(() => {
    if (!open) {
      triedRef.current = false
      return
    }
    if (
      !client ||
      !availabilityEnabled ||
      !exec.startsWith('runtime:') ||
      availabilityState !== 'unavailable' ||
      triedRef.current ||
      !mobileStructuredAgentAvailabilityFeed(client).canReopen()
    ) {
      return
    }
    triedRef.current = true
    onWakeRelayedHost()
  }, [availabilityState, availabilityEnabled, client, onWakeRelayedHost, open, exec])
}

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
  const worktreePath = worktreePathOf(args.worktreeId)
  const needsWindowsRuntimeCheck =
    !isFolderWorkspace &&
    (isWindowsDrivePath(detectedRepo?.path) || isWindowsDrivePath(worktreePath))
  const needsWorkspaceNativeCheck = isFolderWorkspace || needsWindowsRuntimeCheck
  // settings.get is read from the paired desktop, so a relayed Windows server's global default is unknown (fail closed).
  const globalWslDefault =
    target.exec.startsWith('runtime:') || windowsGlobalWslDefaultOf(args.settingsData)
  const workspaceMayOfferChat =
    args.allowChatOnly &&
    args.structuredHost &&
    args.hostCapabilities?.includes(AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY) === true &&
    args.hostCapabilities?.includes(AGENT_SESSION_PHONE_AVAILABILITY_RUNTIME_CAPABILITY) === true &&
    availabilityRelayed &&
    supportsMobileExistingAgentLaunch(args.hostCapabilities) &&
    args.detectedReady &&
    !args.detectionError &&
    !target.exec.startsWith('ssh:') &&
    !isRepoUnknownOrElsewhere(args.worktreeId, detectedRepo)
  const workspaceNativeCheckEnabled =
    connected && open && needsWorkspaceNativeCheck && args.hasSettings && workspaceMayOfferChat
  const host = { hostId: args.hostId, client }
  const catalogTarget = { exec: target.exec }
  const checkFolder = workspaceNativeCheckEnabled && isFolderWorkspace
  const folders = useHostQuery(folderCatalogQuery, host, catalogTarget, NO_INPUT, {
    enabled: checkFolder,
    subscribed: checkFolder
  })
  const folderCatalog =
    checkFolder && !folders.isFetching && folders.isSuccess ? folders.data : undefined
  const runtimeCheck = useMemo(() => {
    if (!workspaceNativeCheckEnabled) {
      return false
    }
    if (isFolderWorkspace) {
      return (
        folderCatalog && folderRuntimeCheck(folderCatalog, args.worktreeId.slice('folder:'.length))
      )
    }
    return detectedRepo?.id ? [detectedRepo.id] : !globalWslDefault
  }, [
    workspaceNativeCheckEnabled,
    isFolderWorkspace,
    folderCatalog,
    args.worktreeId,
    detectedRepo?.id,
    globalWslDefault
  ])
  const checkProjects = Array.isArray(runtimeCheck)
  const projects = useHostQuery(projectPreferencesQuery, host, catalogTarget, NO_INPUT, {
    enabled: checkProjects,
    subscribed: checkProjects
  })
  const preferences =
    checkProjects && !projects.isFetching && projects.isSuccess ? projects.data : undefined
  const workspaceNative = useMemo(
    () =>
      Array.isArray(runtimeCheck)
        ? preferences && runsOnHost(runtimeCheck, preferences, globalWslDefault)
        : runtimeCheck,
    [runtimeCheck, preferences, globalWslDefault]
  )
  const canUseAvailability =
    workspaceMayOfferChat && (!needsWorkspaceNativeCheck || workspaceNative === true)
  // Wait for detection (and any open-triggered refresh/wake) so idle-stopped WSL hosts wake first and non-native workspaces never subscribe.
  const availabilityEnabled = connected && open && canUseAvailability && args.detectionSettled
  const availability = useMobileStructuredAgentAvailability(client, availabilityEnabled)
  useWakeRelayedHostOnce({
    client,
    open,
    exec: target.exec,
    availabilityEnabled,
    availabilityState: availability.state,
    onWakeRelayedHost
  })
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
    (checkFolder && folders.isFetching) ||
    (checkProjects && projects.isFetching) ||
    (canUseAvailability && (!args.detectionSettled || availability.state === 'pending'))
  return { availableChatAgents, waiting }
}
