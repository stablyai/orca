import { withoutBlockedFullAccess } from '../../../../../shared/agent-launch/permissions/agent-full-access-args'
import { useAppStore } from '@/store/index'
import { buildAgentResumeStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { clientRunsWorkspace } from '@/lib/workspace/ownership/resolve-owner'
import {
  createLocalRuntimeProjectLookup,
  getLocalProjectExecutionRuntimeContext,
  type LocalRuntimeProjectLookup
} from '@/runtime/hosts/preflight/local-preflight-context'
import { isSessionHeldByAnotherPane } from '@/lib/agent-session/identity/claude-session-pane-holders'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  conversationAgentOf,
  savedLaunchConfigOf
} from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import { normalizeAgentProviderSession } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type {
  AgentProviderSessionMetadata,
  ResumableTuiAgent,
  SleepingAgentLaunchConfig
} from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { resolveResumeLaunchRecipe } from '../../../../../shared/agent-launch/choices/resume-launch-recipe'
import { resolveAgentLaunchCommand } from '../../../../../shared/agent-launch/startup/tui-agent-launch-command'
import { resolveStartupShell } from '../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { withPowerShellCallOperator } from '../../../../../shared/agent-launch/startup/powershell-call-operator'
import { withFreshOmpLaunch } from '#shared/agent-launch/startup/omp-fresh-launch'
import { recordedFreshAntigravityRestartStartup } from './antigravity-fresh-restart-startup'
import { resolveAccountRestartLaunchTarget } from './account-restart-launch-target'
import type { AppState } from '@/store/types'
import type { AccountRestartAgent } from '@/store/terminals/terminal-contracts'
import type { ProjectExecutionRuntimeResolution } from '../../../../../shared/execution-host/project-execution-runtime'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
export {
  CODEX_WINDOWS_RESTART_UNAVAILABLE,
  isWindowsCodexRestartKeptRunning,
  notifyWindowsCodexRestartKeptOldAccount,
  showWindowsCodexRestartRefusal
} from './windows-codex-restart-refusal'

/** An in-place pane restart's startup: the pane's shell runs `command` once it is ready. */
export type PaneAgentRestartStartup = {
  command: string
  startupCommandDelivery: 'shell-ready'
  launchAgent: TuiAgent
  env?: Record<string, string>
  launchConfig?: SleepingAgentLaunchConfig
  resumeProviderSession?: AgentProviderSessionMetadata
}

export type AgentAccountRestartStartup = PaneAgentRestartStartup & {
  launchAgent: AccountRestartAgent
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

export type AccountRestartPane = {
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
  const state = useAppStore.getState()
  const paneKey = makePaneKey(args.tabId, args.leafId)
  const entry = state.agentStatusByPaneKey.get(paneKey)
  const sleeping = state.sleepingAgentSessionsByPaneKey[paneKey]
  const agentType = conversationAgentOf(entry?.agentType ?? sleeping?.agent, entry?.harness)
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
    ? savedLaunchConfigOf(
        entry.agentType,
        state.getAgentLaunchConfigForStatusEntry(entry),
        entry.harness
      )
    : sleeping?.agent === agent
      ? sleeping.launchConfig
      : undefined
  const startup = buildPaneAgentResumeStartup({ agent, providerSession, launchConfig }, args)
  return startup ? { ...startup, launchAgent: agent } : null
}

/** The `--resume` startup for a named conversation, with the launch recipe it was started with. */
export function buildPaneAgentResumeStartup(
  source: {
    agent: ResumableTuiAgent
    providerSession: AgentProviderSessionMetadata
    launchConfig?: SleepingAgentLaunchConfig
  },
  args: AccountRestartPane
): PaneAgentRestartStartup | null {
  const { agent, providerSession, launchConfig } = source
  const state = useAppStore.getState()
  const resumeTarget = resolveAccountRestartLaunchTarget(
    state,
    args,
    readCachedLocalProjectRuntime(state, args.worktreeId, args.lookupCache)
  )
  const resolvedTabStartupCwd =
    args.startupCwd !== undefined
      ? (args.startupCwd ?? undefined)
      : state.tabsByWorktree[args.worktreeId]?.find((tab) => tab.id === args.tabId)?.startupCwd
  const startupPlan = buildAgentResumeStartupPlan({
    agent,
    providerSession,
    cmdOverrides: state.settings?.agentCmdOverrides ?? {},
    ...resolveResumeLaunchRecipe(
      launchConfig,
      agent,
      providerSession,
      // Why null: this client's proxy and CA paths are wrong on a paired server.
      clientRunsWorkspace(state, args.worktreeId) ? state.settings : null
    ),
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
  const resume = resolveAgentAccountRestartResumeStartup(agent, args)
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
  if (agent === 'antigravity') {
    if (!paneStillRunsAgent(agent, args)) {
      return null
    }
    const state = useAppStore.getState()
    const recorded = recordedFreshAntigravityRestartStartup(state, args, () =>
      resolveAccountRestartLaunchTarget(
        state,
        args,
        readCachedLocalProjectRuntime(state, args.worktreeId, args.lookupCache)
      )
    )
    if (recorded) {
      return recorded
    }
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
  return { ...buildPaneAgentFreshStartup(agent, args), launchAgent: agent }
}

/** A fresh launch of `agent`, keeping the recorded launch command, arguments and env when known. */
export function buildPaneAgentFreshStartup(
  agent: TuiAgent,
  args: AccountRestartTarget,
  launchConfig?: SleepingAgentLaunchConfig
): PaneAgentRestartStartup {
  const state = useAppStore.getState()
  const overrides = state.settings?.agentCmdOverrides ?? {}
  const target = resolveAccountRestartLaunchTarget(
    state,
    args,
    getLocalProjectExecutionRuntimeContext(state, args.worktreeId)
  )
  const shell = resolveStartupShell(target.platform, target.shell)
  // The recorded launch passes the team's full-access rule with the user's own overrides.
  const allowed = withoutBlockedFullAccess(
    {
      cmdOverrides: launchConfig?.agentCommand
        ? { ...overrides, [agent]: launchConfig.agentCommand }
        : overrides,
      // A recorded command already carries its arguments; pass them through one field only.
      agentArgs: launchConfig?.agentCommand ? null : launchConfig?.agentArgs || null,
      agentEnv: launchConfig?.agentEnv
    },
    { agent, platform: target.platform, shell }
  )
  const command = resolveAgentLaunchCommand({
    agent,
    cmdOverrides: allowed.cmdOverrides,
    agentArgs: allowed.agentArgs,
    platform: target.platform,
    agentHostPlatform: target.agentHostPlatform,
    shell
  })
  if (!command.ok) {
    throw new Error(command.error)
  }
  const env = allowed.agentEnv
  // A bare omp would reopen the folder's last session when its own auto-resume is on.
  const freshCommand =
    agent === 'omp' ? withFreshOmpLaunch(command.command, shell) : command.command
  return {
    command: withPowerShellCallOperator(freshCommand, target.shell),
    startupCommandDelivery: 'shell-ready',
    launchAgent: agent,
    ...(env && Object.keys(env).length > 0 ? { env } : {}),
    ...(launchConfig ? { launchConfig: withoutResumePointers(launchConfig) } : {})
  }
}

/** A fresh session keeps the launch options, never the old conversation's pointers a later resume would follow. */
function withoutResumePointers({
  ompResumeFilePath: _omp,
  forkParentSessionId: _fork,
  ...launchOptions
}: SleepingAgentLaunchConfig): SleepingAgentLaunchConfig {
  return launchOptions
}
