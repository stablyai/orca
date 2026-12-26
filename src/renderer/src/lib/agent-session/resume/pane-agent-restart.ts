import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { withLaunchModelArgs } from '../../../../../shared/agent-session/lifecycle/resume/sleeping-agent-launch-config'
import { useAppStore } from '@/store/index'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  RuntimeConnectionChangedBeforeSendError,
  RuntimeRpcCallError
} from '@/runtime/rpc/calls/runtime-rpc-result'
import type { AppState } from '@/store/types'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  isResumableTuiAgent,
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata,
  type SleepingAgentLaunchConfig
} from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { getAiVaultAgentProviderSession } from '../../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import { isAiVaultAgent } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { isSessionHeldByAnotherPane } from '../identity/claude-session-pane-holders'
import { pickPaneAgentRestartSession } from '../../../../../shared/native-chat/agent-presence/pane-agent-restart-session'
import {
  buildPaneAgentFreshStartup,
  buildPaneAgentResumeStartup,
  type PaneAgentRestartStartup
} from '../accounts/agent-account-restart-startup'
import {
  paneHoldsRestartTerminal,
  type PaneAgentRestartRefusal,
  type PaneAgentRestartRequest,
  type PaneAgentRestartResult,
  type PaneAgentRestartTarget
} from '../../../../../shared/native-chat/agent-presence/pane-agent-restart-contract'

type PaneAgentRestartSource = {
  agent: TuiAgent
  providerSession: AgentProviderSessionMetadata | null
  launchConfig?: SleepingAgentLaunchConfig
  /** The recipe of the pane's last sessionless row, for a fresh start once that row is gone. */
  sessionlessLaunchConfig?: SleepingAgentLaunchConfig
}

/** The paired host's terminal a pane shows; that host owns its shell and so its restart. */
type PaneHostTerminal = { environmentId: string; handle: string }

type PaneAgentRestartExecutor = {
  /** Restarts one of a tab's panes in place; false when that pane is not mounted here. */
  run: (leafId: string, startup: PaneAgentRestartStartup) => boolean
  hostTerminal: (leafId: string) => PaneHostTerminal | null
  /** The pane as it is now, for refusing a restart meant for a terminal it no longer runs. */
  terminal: (leafId: string) => PaneAgentRestartTarget
}

const executors = new Map<string, PaneAgentRestartExecutor>()

/** The paired host's terminal behind a pane, or null when this window's own host runs it. */
export function paneAgentHostTerminal(paneKey: string): PaneHostTerminal | null {
  const pane = parsePaneKey(paneKey)
  return pane ? (executors.get(pane.tabId)?.hostTerminal(pane.leafId) ?? null) : null
}
// Why: an exit can drop the pane's status row, which held the session and launch recipe.
const lastRunningByPaneKey = new Map<string, PaneAgentRestartSource>()
const REMEMBERED_PANES_MAX = 256
// Status rows are immutable; the live status handle shares rows with its predecessor, so it cannot tell what changed.
const rememberedPaneByEntry = new WeakMap<object, string>()
// Inside main's 15 s wait on this window, itself inside the phone's wait.
const HOST_RESTART_TIMEOUT_MS = 12_000

export function registerPaneAgentRestartExecutor(
  tabId: string,
  executor: PaneAgentRestartExecutor
): () => void {
  executors.set(tabId, executor)
  return () => {
    if (executors.get(tabId) === executor) {
      executors.delete(tabId)
    }
  }
}

/** Keeps what each pane's agent was last running with, so a restart after its exit can reuse it. */
export function rememberRunningPaneAgents(state: AppState): void {
  for (const [paneKey, entry] of state.agentStatusByPaneKey) {
    if (rememberedPaneByEntry.get(entry) === paneKey) {
      continue
    }
    rememberedPaneByEntry.set(entry, paneKey)
    if (!isTuiAgent(entry.agentType)) {
      continue
    }
    const providerSession = normalizeAgentProviderSession(entry.providerSession)
    const launchConfig = state.getAgentLaunchConfigForStatusEntry(entry)
    const known = lastRunningByPaneKey.get(paneKey)
    lastRunningByPaneKey.delete(paneKey)
    lastRunningByPaneKey.set(
      paneKey,
      providerSession
        ? { agent: entry.agentType, providerSession, launchConfig }
        : // A sessionless row keeps the last session to resume and adds only its own recipe.
          {
            ...(known?.agent === entry.agentType ? known : { providerSession: null }),
            agent: entry.agentType,
            sessionlessLaunchConfig: launchConfig
          }
    )
  }
  for (const paneKey of lastRunningByPaneKey.keys()) {
    if (lastRunningByPaneKey.size <= REMEMBERED_PANES_MAX) {
      break
    }
    lastRunningByPaneKey.delete(paneKey)
  }
}

/** The agent a pane runs or last ran, and its conversation, for offering it back once it has gone. */
export function getLastPaneAgent(
  state: AppState,
  paneKey: string
): { agent: TuiAgent; sessionId: string | null } | null {
  return lastPaneAgentOf(paneKey, state.agentStatusByPaneKey.get(paneKey))
}

/** The same, from the pane's own status row, for a reader that subscribes to that row alone. */
export function lastPaneAgentOf(
  paneKey: string,
  entry: ReturnType<AppState['agentStatusByPaneKey']['get']>
): { agent: TuiAgent; sessionId: string | null } | null {
  if (entry && isTuiAgent(entry.agentType)) {
    const session = normalizeAgentProviderSession(entry.providerSession)
    const remembered = lastRunningByPaneKey.get(paneKey)
    const fallback = remembered?.agent === entry.agentType ? remembered.providerSession : null
    return { agent: entry.agentType, sessionId: (session ?? fallback)?.id ?? null }
  }
  const remembered = lastRunningByPaneKey.get(paneKey)
  return remembered
    ? { agent: remembered.agent, sessionId: remembered.providerSession?.id ?? null }
    : null
}

function resolveRestartSource(
  state: AppState,
  request: PaneAgentRestartRequest
): PaneAgentRestartSource | null {
  const entry = state.agentStatusByPaneKey.get(request.paneKey)
  const sleeping = state.sleepingAgentSessionsByPaneKey[request.paneKey]
  const remembered = lastRunningByPaneKey.get(request.paneKey)
  // Every restart runs the requested agent, as the host's own restart does: another agent the pane ran, or runs
  // now, never stands in, and its sessions are not candidates below.
  const agent = request.agent
  if (!isTuiAgent(agent)) {
    return null
  }
  const named =
    request.sessionId && isAiVaultAgent(agent)
      ? getAiVaultAgentProviderSession({
          agent,
          sessionId: request.sessionId,
          ...(request.transcriptPath ? { filePath: request.transcriptPath } : {})
        })
      : null
  const candidates = [
    entry?.agentType === agent
      ? {
          session: normalizeAgentProviderSession(entry.providerSession),
          launchConfig: state.getAgentLaunchConfigForStatusEntry(entry)
        }
      : null,
    sleeping?.agent === agent
      ? {
          session: normalizeAgentProviderSession(sleeping.providerSession),
          launchConfig: sleeping.launchConfig
        }
      : null,
    remembered?.agent === agent
      ? { session: remembered.providerSession, launchConfig: remembered.launchConfig }
      : null
  ]
  const providerSession = pickPaneAgentRestartSession(
    candidates.map((candidate) => candidate?.session ?? null),
    request.sessionId,
    named
  )
  // A fresh start runs the pane's latest sessionless launch again, not a retained session's recipe.
  const sessionlessLaunchConfig =
    request.mode !== 'fresh'
      ? undefined
      : candidates[0] && !candidates[0].session
        ? candidates[0].launchConfig
        : remembered?.agent === agent
          ? remembered.sessionlessLaunchConfig
          : undefined
  // The recipe goes with the session it launched; a named fallback borrows no other session's.
  const launchConfig =
    sessionlessLaunchConfig ??
    candidates.find((candidate) => candidate?.session && candidate.session === providerSession)
      ?.launchConfig ??
    // After an Orca restart the pane knows no recipe; the host's saved one launched this same session, and a
    // fresh start takes it as the agent's recipe.
    ((request.mode === 'fresh' && agent === request.agent) ||
    (providerSession && providerSession.id === request.sessionId)
      ? request.launchConfig
      : undefined)
  return { agent, providerSession, ...(launchConfig ? { launchConfig } : {}) }
}

/** Whether "Resume session" can name a conversation for this pane's agent. */
export function canResumePaneAgent(request: Omit<PaneAgentRestartRequest, 'mode'>): boolean {
  const source = resolveRestartSource(useAppStore.getState(), { ...request, mode: 'resume' })
  return Boolean(source?.providerSession && isResumableTuiAgent(source.agent))
}

/** Restarts the pane's agent in its own pane, as an account switch does: resumed or fresh. */
export async function restartPaneAgent(
  request: PaneAgentRestartRequest
): Promise<PaneAgentRestartResult> {
  const refuse = (reason: PaneAgentRestartRefusal): PaneAgentRestartResult => ({
    ok: false,
    reason
  })
  const pane = parsePaneKey(request.paneKey)
  const executor = pane ? executors.get(pane.tabId) : undefined
  const state = useAppStore.getState()
  // A teammate's viewed workspace is theirs: its panes restart on their own Orca.
  const tabEntry = pane
    ? ownWorkspaceEntries(state.tabsByWorktree)
        .map(([worktreeId, tabs]) => ({ worktreeId, tab: tabs.find((t) => t.id === pane.tabId) }))
        .find((candidate) => candidate.tab)
    : undefined
  if (!pane || !executor || !tabEntry?.tab) {
    return refuse('pane_unavailable')
  }
  // The pane moved on from the terminal the request was meant for: restarting would stop the newer one.
  if (
    !paneHoldsRestartTerminal(request.expectedTerminal, executor.terminal(pane.leafId)) ||
    (request.onlyInChatView && tabEntry.tab.viewMode !== 'chat')
  ) {
    return refuse('failed')
  }
  // Phones see no exit code, so a suspended agent's resume is refused here, where the pane is known.
  if (
    request.mode === 'resume' &&
    state.paneForegroundAgentByPaneKey[request.paneKey]?.suspendedAgent
  ) {
    return refuse('suspended')
  }
  // Why: restarting here would only reattach to the host's live shell, never stopping it.
  const hostTerminal = executor.hostTerminal(pane.leafId)
  if (hostTerminal) {
    return restartPaneAgentOnHost(hostTerminal, request)
  }
  const source = resolveRestartSource(state, request)
  if (!source) {
    return refuse('no_launch_command')
  }
  const target = {
    tabId: pane.tabId,
    leafId: pane.leafId,
    worktreeId: tabEntry.worktreeId,
    shellOverride: tabEntry.tab.shellOverride
  }
  let startup: PaneAgentRestartStartup | null
  try {
    if (request.mode === 'fresh') {
      startup = buildPaneAgentFreshStartup(
        source.agent,
        target,
        withLaunchModelArgs(source.launchConfig)
      )
    } else {
      const { providerSession, agent } = source
      if (!providerSession || !isResumableTuiAgent(agent)) {
        return refuse('no_resume')
      }
      if (isSessionHeldByAnotherPane(state, request.paneKey, providerSession.id)) {
        return refuse('held_elsewhere')
      }
      // The pane's own Resume relaunches with the model it was started with, not only its session.
      startup = buildPaneAgentResumeStartup(
        { agent, providerSession, launchConfig: withLaunchModelArgs(source.launchConfig) },
        target
      )
    }
  } catch {
    return refuse('no_launch_command')
  }
  if (!startup) {
    return refuse(request.mode === 'resume' ? 'no_resume' : 'no_launch_command')
  }
  try {
    return executor.run(pane.leafId, startup) ? { ok: true } : refuse('pane_unavailable')
  } catch {
    return refuse('failed')
  }
}

async function restartPaneAgentOnHost(
  { environmentId, handle }: PaneHostTerminal,
  request: PaneAgentRestartRequest
): Promise<PaneAgentRestartResult> {
  try {
    const { restart } = await callRuntimeRpc(
      { kind: 'environment', environmentId },
      'terminal.restartAgent',
      {
        terminal: handle,
        mode: request.mode,
        agent: request.agent,
        sessionId: request.sessionId,
        transcriptPath: request.transcriptPath
      },
      { timeoutMs: HOST_RESTART_TIMEOUT_MS }
    )
    return restart
  } catch (error) {
    // A reply, or a request never sent, is a failure; a lost or late reply may still have restarted the agent.
    if (
      error instanceof RuntimeRpcCallError ||
      error instanceof RuntimeConnectionChangedBeforeSendError
    ) {
      return { ok: false, reason: 'failed' }
    }
    throw error
  }
}
