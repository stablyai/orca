import { findAgentCopy } from '#shared/agent-launch/catalog/agent-copies'
import { withoutBlockedFullAccess } from '../../../../../shared/agent-launch/permissions/agent-full-access-args'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { useAppStore } from '@/store/index'
import { buildAgentResumeStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import {
  resolveRuntimeHostReportedPlatform,
  resolveRuntimeHostTerminalWindowsShell,
  resolveSshHostReportedPlatform,
  resolveAgentResumeLaunchTarget
} from '@/lib/agent-session/resume/agent-resume-launch-target'
import type { AgentResumeLaunchTarget } from '@/lib/agent-session/resume/agent-resume-launch-target'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  clientRunsWorkspace,
  runtimeEnvironmentIdUnlessTwin
} from '@/lib/workspace/ownership/resolve-owner'
import {
  createLocalRuntimeProjectLookup,
  getLocalProjectExecutionRuntimeContext,
  type LocalRuntimeProjectLookup
} from '@/runtime/hosts/preflight/local-preflight-context'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { isSessionHeldByAnotherPane } from '@/lib/agent-session/identity/claude-session-pane-holders'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  conversationAgentOf,
  savedLaunchConfigOf
} from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import { normalizeAgentProviderSession } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  resolveResumeLaunchRecipe,
  UnknownResumeCopyError
} from '../../../../../shared/agent-launch/choices/resume-launch-recipe'
import { resolveAgentLaunchCommand } from '../../../../../shared/agent-launch/startup/tui-agent-launch-command'
import { resolveStartupShell } from '../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { withPowerShellCallOperator } from '../../../../../shared/agent-launch/startup/powershell-call-operator'
import { recordedFreshAccountRestartStartup } from './recorded-fresh-restart-startup'
import type { AppState } from '@/store/types'
import type { AccountRestartAgent } from '@/store/terminals/terminal-contracts'
import type { ProjectExecutionRuntimeResolution } from '../../../../../shared/execution-host/project-execution-runtime'
export {
  CODEX_WINDOWS_RESTART_UNAVAILABLE,
  isWindowsCodexRestartKeptRunning,
  notifyWindowsCodexRestartKeptOldAccount,
  showWindowsCodexRestartRefusal
} from './windows-codex-restart-refusal'

export type AgentAccountRestartStartup = {
  command: string
  startupCommandDelivery: 'shell-ready'
  launchAgent: AccountRestartAgent
  env?: Record<string, string>
  launchConfig?: SleepingAgentLaunchConfig
  resumeProviderSession?: AgentProviderSessionMetadata
}

export type AccountRestartStartupLookupCache = {
  projectLookup: LocalRuntimeProjectLookup
  projectRuntimeByWorktreeId: Map<string, ProjectExecutionRuntimeResolution | undefined>
}

export function createAccountRestartStartupLookupCache(
  state: Pick<AppState, 'projects'>
): AccountRestartStartupLookupCache {
  return {
    projectLookup: createLocalRuntimeProjectLookup(state.projects),
    projectRuntimeByWorktreeId: new Map()
  }
}

function readCachedLocalProjectRuntime(
  state: AppState,
  worktreeId: string,
  lookupCache?: AccountRestartStartupLookupCache
): ProjectExecutionRuntimeResolution | undefined {
  if (!lookupCache) {
    return getLocalProjectExecutionRuntimeContext(state, worktreeId)
  }
  if (lookupCache.projectRuntimeByWorktreeId.has(worktreeId)) {
    return lookupCache.projectRuntimeByWorktreeId.get(worktreeId)
  }
  const resolved = getLocalProjectExecutionRuntimeContext(
    state,
    worktreeId,
    undefined,
    undefined,
    undefined,
    lookupCache.projectLookup
  )
  lookupCache.projectRuntimeByWorktreeId.set(worktreeId, resolved)
  return resolved
}

type AccountRestartPane = {
  tabId: string
  leafId: string
  worktreeId: string
  shellOverride?: string
  /** Pre-located tab startupCwd (normalized as string | null) to skip per-candidate tabs.find scans. */
  startupCwd?: string | null
  /** Optional per-pass index cache for bulk freshness evaluation in O(N + R + P). */
  lookupCache?: AccountRestartStartupLookupCache
}

type AccountRestartTarget = Pick<AccountRestartPane, 'worktreeId' | 'shellOverride'>

/**
 * The resume startup for the pane's own session, or null when it has none to name.
 * Capture it before restart clears the old pane's status.
 */
export function resolveAgentAccountRestartResumeStartup(
  agent: AccountRestartAgent,
  args: AccountRestartPane
): AgentAccountRestartStartup | null {
  const resume = accountRestartResume(agent, args)
  return resume === 'missing-copy' ? null : resume
}

// A missing copy must also block a fresh start on the base agent.
function accountRestartResume(
  agent: AccountRestartAgent,
  args: AccountRestartPane
): AgentAccountRestartStartup | 'missing-copy' | null {
  const state = useAppStore.getState()
  const paneKey = makePaneKey(args.tabId, args.leafId)
  const entry = state.agentStatusByPaneKey.get(paneKey)
  const sleeping = state.sleepingAgentSessionsByPaneKey[paneKey]
  const agentType = conversationAgentOf(entry?.agentType ?? sleeping?.agent)
  if (agentType !== agent) {
    return null
  }
  if (agent === 'claude' && entry?.executionHost === 'shared') {
    return null
  }
  const providerSession =
    normalizeAgentProviderSession(entry?.providerSession) ??
    normalizeAgentProviderSession(sleeping?.agent === agent ? sleeping.providerSession : undefined)
  if (!providerSession) {
    return null
  }
  const projectRuntime = readCachedLocalProjectRuntime(state, args.worktreeId, args.lookupCache)
  // Why Codex only: a WSL Claude resume reads the guest's selected-account pointer at launch.
  if (
    agent === 'codex' &&
    projectRuntime?.status === 'resolved' &&
    projectRuntime.runtime.kind === 'wsl'
  ) {
    return null
  }
  // A live invocation takes the one decision's answer, none included.
  const launchConfig = entry
    ? savedLaunchConfigOf(entry.agentType, state.getAgentLaunchConfigForStatusEntry(entry))
    : sleeping?.agent === agent
      ? sleeping.launchConfig
      : undefined
  const resumeTarget = resolveAccountRestartLaunchTarget(state, args, projectRuntime)
  const resolvedTabStartupCwd =
    args.startupCwd !== undefined
      ? (args.startupCwd ?? undefined)
      : state.tabsByWorktree[args.worktreeId]?.find((tab) => tab.id === args.tabId)?.startupCwd
  let recipe
  try {
    recipe = resolveResumeLaunchRecipe(
      launchConfig,
      agent,
      providerSession,
      // Why null: this client's proxy and CA paths are wrong on a paired server.
      clientRunsWorkspace(state, args.worktreeId) ? state.settings : null
    )
  } catch (error) {
    if (!(error instanceof UnknownResumeCopyError)) {
      throw error
    }
    return 'missing-copy'
  }
  const startupPlan = buildAgentResumeStartupPlan({
    agent,
    providerSession,
    cmdOverrides: state.settings?.agentCmdOverrides ?? {},
    ...recipe,
    platform: resumeTarget.platform,
    agentHostPlatform: resumeTarget.agentHostPlatform,
    shell: resumeTarget.shell,
    // Both restart executors spawn in the tab's start folder.
    launchCwd:
      resolvedTabStartupCwd ??
      state.getKnownWorktreeById(
        args.worktreeId,
        getExecutionHostIdForWorktree(state, args.worktreeId)
      )?.path
  })
  if (!startupPlan) {
    return null
  }
  return {
    startupCommandDelivery: 'shell-ready',
    launchAgent: agent,
    command: startupPlan.launchCommand,
    ...(startupPlan.env ? { env: startupPlan.env } : {}),
    launchConfig: startupPlan.launchConfig,
    // Main repins launch home only when the spawn names its resumed session; keep that identity with the account move.
    resumeProviderSession: providerSession
  }
}

/** Account-switch startup: Codex and Antigravity can relaunch fresh; Claude requires its recorded conversation. */
export function buildPaneAccountRestartStartup(
  agent: AccountRestartAgent,
  args: AccountRestartPane
): AgentAccountRestartStartup | null {
  const resume = accountRestartResume(agent, args)
  if (resume === 'missing-copy') {
    return null
  }
  const sessionId = resume?.resumeProviderSession?.id
  // Why here: another pane may have resumed the session since the restart was queued.
  if (
    agent === 'claude' &&
    sessionId &&
    isSessionHeldByAnotherPane(
      useAppStore.getState(),
      makePaneKey(args.tabId, args.leafId),
      sessionId
    )
  ) {
    return null
  }
  if (resume || agent === 'claude') {
    return resume
  }
  // Why: a fresh agy replaces whatever runs there, so the pane must still show agy, not another agent or its shell.
  if (agent === 'antigravity' && !paneStillRunsAgent(agent, args)) {
    return null
  }
  const state = useAppStore.getState()
  const recorded = recordedFreshAccountRestartStartup(agent, state, args, () =>
    resolveAccountRestartLaunchTarget(
      state,
      args,
      readCachedLocalProjectRuntime(state, args.worktreeId, args.lookupCache)
    )
  )
  if (recorded) {
    const copy = recorded.launchConfig?.agentCopy
    if (
      copy &&
      clientRunsWorkspace(state, args.worktreeId) &&
      findAgentCopy(state.settings, copy)?.agent !== agent
    ) {
      return null
    }
    return recorded
  }
  return buildFreshAccountRestartStartup(agent, args)
}

function paneStillRunsAgent(agent: AccountRestartAgent, args: AccountRestartPane): boolean {
  const state = useAppStore.getState()
  const paneKey = makePaneKey(args.tabId, args.leafId)
  const entry = state.agentStatusByPaneKey.get(paneKey)
  const foreground = state.paneForegroundAgentByPaneKey[paneKey]
  if (foreground?.shellForeground || (foreground?.agent && foreground.agent !== agent)) {
    return false
  }
  if (entry) {
    return entry.agentType === agent
  }
  const tab = state.tabsByWorktree[args.worktreeId]?.find(
    (candidate) => candidate.id === args.tabId
  )
  return foreground?.agent === agent || tab?.launchAgent === agent
}

export function buildFreshAccountRestartStartup(
  agent: Exclude<AccountRestartAgent, 'claude'>,
  args: AccountRestartTarget
): AgentAccountRestartStartup {
  const state = useAppStore.getState()
  const target = resolveAccountRestartLaunchTarget(
    state,
    args,
    getLocalProjectExecutionRuntimeContext(state, args.worktreeId)
  )
  const shell = resolveStartupShell(target.platform, target.shell)
  const command = resolveAgentLaunchCommand({
    ...withoutBlockedFullAccess(
      { cmdOverrides: state.settings?.agentCmdOverrides ?? {} },
      { agent, platform: target.platform, shell }
    ),
    agent,
    platform: target.platform,
    agentHostPlatform: target.agentHostPlatform,
    shell
  })
  if (!command.ok) {
    throw new Error(command.error)
  }
  return {
    command: withPowerShellCallOperator(command.command, target.shell),
    startupCommandDelivery: 'shell-ready',
    launchAgent: agent
  }
}

function resolveAccountRestartLaunchTarget(
  state: AppState,
  args: AccountRestartTarget,
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
): AgentResumeLaunchTarget {
  const executionHostId = getExecutionHostIdForWorktree(state, args.worktreeId)
  const worktree = state.getKnownWorktreeById(args.worktreeId, executionHostId)
  const repo = worktree
    ? getIndexedReposById(state.repos, worktree.repoId).find((entry) =>
        repoMatchesHostIdentity(entry, worktree.repoId, executionHostId)
      )
    : null
  // Why: a folder or nested-SSH workspace on a server runs on its SSH target, not the server.
  const connectionId = repo?.connectionId ?? getConnectionIdFromState(state, args.worktreeId)
  return resolveAgentResumeLaunchTarget({
    projectRuntime,
    connectionId,
    executionHostId,
    worktreePath: worktree?.path,
    terminalWindowsShell: state.settings?.terminalWindowsShell,
    tabShellOverride: args.shellOverride,
    remotePlatform: resolveSshHostReportedPlatform(
      state,
      executionHostId,
      runtimeEnvironmentIdUnlessTwin(state, args.worktreeId),
      connectionId
    ),
    runtimeHostPlatform: resolveRuntimeHostReportedPlatform(readRuntimeStatuses(), executionHostId),
    runtimeHostTerminalWindowsShell: resolveRuntimeHostTerminalWindowsShell(
      readRuntimeStatuses(),
      executionHostId
    )
  })
}
