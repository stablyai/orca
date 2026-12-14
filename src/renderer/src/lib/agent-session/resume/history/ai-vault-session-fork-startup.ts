import {
  parseExecutionHostId,
  type ExecutionHostScope
} from '../../../../../../shared/execution-host/execution-host'
import { agentForksByTranscriptReference } from '../../../../../../shared/agent-launch/startup/agent-resume-argv'
import {
  assertAiVaultCopiedSessionStoreAllowed,
  buildAiVaultForkStartup,
  buildAiVaultLocalResumeStartup,
  type AiVaultResumeLaunchSettings,
  type AiVaultResumeStartup
} from '../../../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import { parseWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import {
  getHostShellForProjectRuntime,
  isWslShellName
} from '../../../../../../shared/shell/launch/local-windows-terminal-runtime'
import { resolveWindowsShellStartupFamily } from '../../../../../../shared/shell/launch/windows-terminal-shell'
import { lastVerifiedRuntimeStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  resolveAiVaultResumeHost,
  type AiVaultResumeWorktreeArgs
} from '@/lib/agent-session/resume/history/ai-vault-resume-command'
import { getAiVaultResumeWorkspacePath } from '@/lib/agent-session/resume/history/ai-vault-resume-shell'
import {
  getAiVaultResumeWorkspaceExecutionHostId,
  getAiVaultResumeWorkspaceTargetStatus
} from '@/lib/agent-session/resume/history/ai-vault-resume-target'
import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { readHostAgentStartupSettings } from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import {
  captureWebSessionIntentOwner,
  matchesWebSessionIntentOwner
} from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import type { WebSessionIntentOwner } from '@/runtime/web-session-tabs-sync/identity/web-session-intent-owner'
import {
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '@/store/types'
import { translate } from '@/i18n/i18n'

type CliForkWorktreeArgs = Omit<AiVaultResumeWorktreeArgs, 'agentArgs' | 'commandOverride'>

export type AiVaultCliForkTargetState = Pick<
  AppState,
  'folderWorkspaces' | 'projectGroups' | 'repos' | 'worktreesByRepo'
> &
  Partial<Pick<AppState, 'activeRepoId' | 'activeWorktreeId' | 'projects' | 'settings'>> & {
    runtimeStatusByEnvironmentId?: RuntimeStatuses
  }

function isWindowsPath(path: string | null | undefined): boolean {
  return Boolean(path && (/^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\')))
}

export function isAiVaultLocalCliForkBlockedByWsl(args: {
  agent?: string | null
  state: AiVaultCliForkTargetState
  workspaceId: string | null | undefined
  sessionFilePath: string | null | undefined
  settings?: Pick<AiVaultResumeLaunchSettings, 'terminalWindowsShell'> | null
}): boolean {
  if (!args.agent || !agentForksByTranscriptReference(args.agent) || !args.workspaceId) {
    return false
  }
  const targetStatus = getAiVaultResumeWorkspaceTargetStatus(args.state, args.workspaceId)
  if (targetStatus !== 'local' && targetStatus !== 'runtime') {
    return false
  }
  const workspacePath = getAiVaultResumeWorkspacePath(args.state, args.workspaceId)
  if (workspacePath && parseWslUncPath(workspacePath)) {
    return true
  }
  const workspaceKey = parseWorkspaceKey(args.workspaceId)
  const runtimeState = {
    activeRepoId: args.state.activeRepoId ?? null,
    activeWorktreeId: args.state.activeWorktreeId ?? null,
    projects: args.state.projects ?? [],
    settings: args.state.settings ?? null,
    folderWorkspaces: selectFolderWorkspaces(args.state),
    projectGroups: args.state.projectGroups ?? [],
    repos: args.state.repos,
    worktreesByRepo: selectWorktreesByRepo(args.state)
  }
  if (targetStatus === 'runtime') {
    const executionHost = parseExecutionHostId(
      getAiVaultResumeWorkspaceExecutionHostId(runtimeState, args.workspaceId)
    )
    const statuses = args.state.runtimeStatusByEnvironmentId ?? readRuntimeStatuses()
    const runtimeShell =
      args.settings?.terminalWindowsShell ??
      (executionHost?.kind === 'runtime'
        ? lastVerifiedRuntimeStatus(statuses.get(executionHost.environmentId))?.terminalWindowsShell
        : null)
    return (
      workspaceKey?.type === 'folder' &&
      isWindowsPath(workspacePath) &&
      isWslShellName(runtimeShell ?? undefined)
    )
  }
  if (CLIENT_PLATFORM !== 'win32' && !isWindowsPath(workspacePath)) {
    return false
  }
  const runtime = getLocalProjectExecutionRuntimeContext(
    runtimeState,
    workspaceKey?.type === 'worktree' ? workspaceKey.worktreeId : args.workspaceId,
    'win32'
  )
  if (runtime?.status === 'repair-required') {
    return true
  }
  if (runtime?.status === 'resolved') {
    return runtime.runtime.kind === 'wsl'
  }
  return isWslShellName((args.settings ?? runtimeState.settings)?.terminalWindowsShell ?? undefined)
}

export function captureAiVaultCliForkOwner(
  executionHostId: ExecutionHostScope | undefined
): WebSessionIntentOwner | null {
  const host = parseExecutionHostId(executionHostId)
  return host?.kind === 'runtime' ? captureWebSessionIntentOwner(host.environmentId) : null
}

export function conversationHostUnavailableError(): Error {
  return new Error(
    translate('auto.lib.nativeChatCliFork.hostUnavailable', 'The conversation host is unavailable.')
  )
}

/** Read before preparing: a paired host's copy must not be made for a handoff that would be refused. */
export async function readAiVaultCliForkLaunchSettings(args: {
  owner: WebSessionIntentOwner | null
  localSettings: AiVaultResumeLaunchSettings | null | undefined
  signal?: AbortSignal
}): Promise<AiVaultResumeLaunchSettings | null | undefined> {
  const { owner } = args
  if (!owner) {
    return args.localSettings
  }
  const hostSettings = await readHostAgentStartupSettings(owner, args.signal)
  if (!hostSettings || !matchesWebSessionIntentOwner(owner)) {
    throw conversationHostUnavailableError()
  }
  return hostSettings
}

export function buildAiVaultCliForkStartupForWorktree(
  args: CliForkWorktreeArgs & {
    copied: boolean
    owner: WebSessionIntentOwner | null
    settings: AiVaultResumeLaunchSettings | null | undefined
  }
): AiVaultResumeStartup | null {
  const { owner, session, settings } = args
  if (owner && !matchesWebSessionIntentOwner(owner)) {
    throw conversationHostUnavailableError()
  }
  const workspaceId = args.worktreeId ?? args.state.activeWorktreeId ?? null
  if (
    isAiVaultLocalCliForkBlockedByWsl({
      agent: session.agent,
      state: args.state,
      workspaceId,
      sessionFilePath: session.filePath,
      settings
    })
  ) {
    return null
  }
  const resolvedHost = resolveAiVaultResumeHost(args)
  const host =
    agentForksByTranscriptReference(session.agent) &&
    resolvedHost.platform === 'win32' &&
    parseExecutionHostId(session.executionHostId)?.kind === 'runtime' &&
    settings?.terminalWindowsShell
      ? {
          ...resolvedHost,
          liveShell: resolveWindowsShellStartupFamily(
            getHostShellForProjectRuntime(undefined, settings.terminalWindowsShell)
          )
        }
      : resolvedHost
  const startupArgs = { session, host, settings }
  if (args.copied) {
    assertAiVaultCopiedSessionLaunchAllowed(args)
    return {
      ...buildAiVaultLocalResumeStartup({ ...startupArgs, embedCwd: false }),
      agent: session.agent
    }
  }
  return buildAiVaultForkStartup(startupArgs)
}

/** Runtime hosts validate their own launch settings when making the copy. */
export function assertAiVaultCopiedSessionLaunchAllowed(args: CliForkWorktreeArgs): void {
  if (parseExecutionHostId(args.session.executionHostId)?.kind === 'runtime') {
    return
  }
  assertAiVaultCopiedSessionStoreAllowed({
    session: args.session,
    host: resolveAiVaultResumeHost(args),
    settings: args.state.settings
  })
}
