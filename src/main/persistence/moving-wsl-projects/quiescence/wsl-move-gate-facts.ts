/**
 * The terminal gate's production facts (mover design, section 3.2), each read from the store that
 * owns it: agent state from the hook server's status store (the single owner, AGENTS.md: Agent
 * Status), foreground work from the same process probe the close-tab warning uses, and running
 * automation runs and live orchestration dispatches from their own stores. This only reads.
 */
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { getAgentResumeArgv } from '#shared/agent-launch/startup/agent-resume-argv'
import { isResumableTuiAgent } from '#shared/agent-session/lifecycle/agent-session-resume'
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '#shared/automations/history/automation-run'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { probePtyRunningWorkWithInspection } from '#shared/terminal/pty/lifecycle/pty-running-work-probe'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { TerminalProcessInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { WslMoveUnverifiableReason } from '#shared/wsl-move/wsl-move-unverifiable-reason'
import type { WslMoveTerminalScope } from '../execution/wsl-move-driver-ports'
import type { WslGuestPaneForeground } from './wsl-move-guest-foreground'
import {
  logWslMoveTerminalChecks,
  uncheckableWslMovePane,
  unlistedWslMovePanes,
  wslMoveTerminalCheck
} from './wsl-move-unlisted-terminals'
import {
  explainUnreadableWslMovePane,
  mayHideGuestWork,
  runsWindowsProgram,
  type WslMovePaneTraces
} from './wsl-move-unreadable-pane'
import { WSL_MOVE_LIVE_WORKER_STATES } from '../desktop-state/wsl-move-orchestration-history-rewrite'
import type { WslMoveRestoreHintPane } from '../terminal-state/wsl-move-restore-hints'
import type {
  WslMoveChatFacts,
  WslMoveGateInputs,
  WslMovePaneFacts
} from './wsl-move-terminal-gate'

export type WslMoveLiveTerminal = {
  ptyId: string
  workspaceId: string
  paneKey: string | null
  /** The key its shell was started with, which stays when the pane moves to another tab. */
  shellPaneKey?: string | null
  wslDistro: string | null
  foregroundAgent: string | null
}

export type WslMoveDispatchRow = {
  dispatchId: string
  worktreeId: string | null
  state: string
  /** Whether a chat worker's agent runs here or will continue by itself; null for a terminal worker. */
  chatAgent: 'running' | 'stopped' | null
}

export type WslMoveGateFactSources = WslMovePaneTraces & {
  listTerminals: (workspaceIds: readonly string[]) => readonly WslMoveLiveTerminal[]
  /**
   * The pane a terminal is bound to, for one the runtime rediscovered after a relaunch and has not
   * named yet; without it the terminal reads unverifiable and blocks every move.
   */
  paneKeyForPty?: (ptyId: string) => string | null
  /** The running sessions the terminal service holds for the scope; null when it did not answer. */
  liveSessions: (scope: WslMoveTerminalScope) => Promise<readonly string[] | null>
  inspect: (ptyId: string) => Promise<TerminalProcessInspection>
  /** The hook server's rows for a pane. */
  agentRows: (paneKey: string) => readonly AgentStatusIpcPayload[]
  /** The pane's saved scrollback in bytes; 0 when none. */
  scrollbackBytes: (tabId: string, leafId: string) => Promise<number>
  /** The workspaces' native chats a move must wait for; idle ones are left out. */
  chats: (workspaceIds: readonly string[]) => Promise<readonly WslMoveChatFacts[]>
  automationRuns: () => readonly AutomationRun[]
  dispatches: () => Promise<readonly WslMoveDispatchRow[]>
  /**
   * Bridge WSL panes read inside their distro: on Windows the host sees only `wsl.exe`, which
   * every live pane has. Absent off Windows. Never rejects into an idle verdict.
   */
  guestForegrounds?: (
    distro: string,
    paneKeys: readonly string[]
  ) => Promise<ReadonlyMap<string, WslGuestPaneForeground>>
}

// The close-tab warning's budget; a probe that does not answer reads as unverifiable and blocks.
const PROBE_TIMEOUT_MS = 3_000

const LIVE_WORKER_STATES: ReadonlySet<string> = new Set(WSL_MOVE_LIVE_WORKER_STATES)
// A crash or restart leaves a chat worker in these for good; `chats` tells whether it still runs.
const UNDECIDED_WORKER_STATES: ReadonlySet<string> = new Set([
  'start_unknown',
  'stopping',
  'stop_unknown'
])

export async function collectWslMoveGateInputs(
  sources: WslMoveGateFactSources,
  scope: WslMoveTerminalScope
): Promise<WslMoveGateInputs> {
  const terminals = withPaneKeys(sources, sources.listTerminals(scope.workspaceIds))
  // After the list: a terminal that ends in between is then in neither.
  const live = await withTimeout(sources.liveSessions(scope), PROBE_TIMEOUT_MS, null)
  const probes = await probePtyRunningWorkWithInspection(
    terminals.map((terminal) => terminal.ptyId),
    { timeoutMs: PROBE_TIMEOUT_MS },
    sources.inspect
  )
  // An ended session never reads `exited`: its owner refuses the inspection, and the census drops it.
  const distroByPty = new Map(terminals.map(({ ptyId, wslDistro }) => [ptyId, wslDistro]))
  const verdicts = new Map(
    probes.map((probe) => [
      probe.ptyId,
      probe.verdict === 'exited' && mayHideGuestWork(probe, distroByPty.get(probe.ptyId) ?? null)
        ? 'unverifiable'
        : probe.verdict
    ])
  )
  const windowsPrograms = new Set(probes.filter(runsWindowsProgram).map(({ ptyId }) => ptyId))
  const guest = await readGuestForegrounds(
    sources,
    terminals.filter((terminal) => verdicts.get(terminal.ptyId) !== 'exited')
  )
  const { answers, failures } = guest
  const panes = unlistedWslMovePanes(terminals, live, sources.paneKeyForPty)
  const checks: string[] = []
  for (const terminal of terminals) {
    const verdict = verdicts.get(terminal.ptyId) ?? 'unverifiable'
    const guestAnswer = answers.get(terminal.ptyId)
    const answer =
      verdict === 'live'
        ? (guestAnswer ?? 'process-running')
        : verdict === 'unverifiable' && guestAnswer && guestAnswer !== 'unverifiable'
          ? guestAnswer
          : null
    const read =
      verdict === 'exited'
        ? 'shell-idle'
        : answer === null
          ? 'unverifiable'
          : typeof answer === 'object'
            ? 'process-running'
            : answer
    const { ptyId, paneKey } = terminal
    const pane = paneKey ? parsePaneKey(paneKey) : null
    const cause =
      paneKey && read === 'unverifiable'
        ? explainUnreadableWslMovePane(sources, {
            ptyId,
            paneKey,
            failure: failures.get(ptyId),
            windowsProgram: windowsPrograms.has(ptyId)
          })
        : null
    const foreground = cause === 'windows-program' ? 'process-running' : read
    checks.push(wslMoveTerminalCheck(ptyId, verdict, guestAnswer, foreground))
    if (!paneKey || !pane) {
      // A terminal with no pane cannot be restored on the host, so it can never pass as idle.
      panes.push(uncheckableWslMovePane(`pty:${ptyId}`, 'no_pane'))
      continue
    }
    // An agent on Windows gets no say: at rest it would let the terminal pass.
    const agentRows = cause === 'windows-program' ? [] : sources.agentRows(paneKey)
    const agent = agentFacts(
      agentRows,
      typeof answer === 'object' && answer !== null ? answer.agent : terminal.foregroundAgent
    )
    panes.push({
      paneKey,
      foreground,
      ...(cause && cause !== 'windows-program' ? { cause } : {}),
      ...(agent ? { agent } : {}),
      scrollbackBytes: await sources.scrollbackBytes(pane.tabId, pane.leafId).catch(() => -1)
    })
  }
  logWslMoveTerminalChecks(terminals, live, checks)
  const inScope = workspaceMatcher(scope)
  return {
    panes,
    chats: await sources.chats(scope.workspaceIds),
    runningAutomationRunIds: sources
      .automationRuns()
      .filter((run) => !isFinalAutomationRunStatus(run.status) && inScope(run.workspaceId))
      .map((run) => run.id),
    activeDispatchIds: (await sources.dispatches())
      .filter(
        (row) =>
          LIVE_WORKER_STATES.has(row.state) && inScope(row.worktreeId) && !isLostChatWorker(row)
      )
      .map((row) => row.dispatchId)
  }
}

/** Nothing settles such a row after a restart, and an agent left over is the pause's to find. */
function isLostChatWorker({ state, chatAgent }: WslMoveDispatchRow): boolean {
  return (
    chatAgent !== null &&
    (UNDECIDED_WORKER_STATES.has(state) || (state === 'ready' && chatAgent === 'stopped'))
  )
}

async function readGuestForegrounds(
  sources: WslMoveGateFactSources,
  terminals: readonly WslMoveLiveTerminal[]
): Promise<{
  answers: Map<string, WslGuestPaneForeground>
  /** Why an answer is `unverifiable`. */
  failures: Map<string, WslMoveUnverifiableReason>
}> {
  const byPty = new Map<string, WslGuestPaneForeground>()
  const failures = new Map<string, WslMoveUnverifiableReason>()
  const read = sources.guestForegrounds
  if (!read) {
    return { answers: byPty, failures }
  }
  const byDistro = new Map<string, WslMoveLiveTerminal[]>()
  for (const terminal of terminals) {
    if (terminal.wslDistro && terminal.paneKey) {
      byDistro.set(terminal.wslDistro, [...(byDistro.get(terminal.wslDistro) ?? []), terminal])
    }
  }
  await Promise.all(
    [...byDistro].map(async ([distro, members]) => {
      const keys = members.map((terminal) => terminal.shellPaneKey ?? terminal.paneKey ?? '')
      const answers = await read(distro, keys).catch(() => null)
      members.forEach(({ ptyId }, index) => {
        const key = keys[index]
        // One answer for two terminals says nothing about which of them it is.
        const isShared = keys.indexOf(key) !== keys.lastIndexOf(key)
        const answer = answers?.get(key)
        byPty.set(ptyId, (!isShared && answer) || 'unverifiable')
        if (isShared || !answer || answer === 'unverifiable') {
          failures.set(ptyId, isShared ? 'shared_key' : answer ? 'no_shell' : 'distro_unread')
        }
      })
    })
  )
  return { answers: byPty, failures }
}

/** The panes the pause carries, read while their sessions still run. */
export function listWslMovePanes(
  sources: Pick<WslMoveGateFactSources, 'listTerminals' | 'paneKeyForPty'>,
  scope: WslMoveTerminalScope
): WslMoveRestoreHintPane[] {
  return withPaneKeys(sources, sources.listTerminals(scope.workspaceIds)).flatMap((terminal) =>
    terminal.paneKey
      ? [
          {
            paneKey: terminal.paneKey,
            sessionId: terminal.ptyId,
            wslDistro: terminal.wslDistro,
            ...(terminal.shellPaneKey ? { shellPaneKey: terminal.shellPaneKey } : {})
          }
        ]
      : []
  )
}

function withPaneKeys(
  sources: Pick<WslMoveGateFactSources, 'paneKeyForPty'>,
  terminals: readonly WslMoveLiveTerminal[]
): WslMoveLiveTerminal[] {
  return terminals.map((terminal) =>
    terminal.paneKey
      ? terminal
      : { ...terminal, paneKey: sources.paneKeyForPty?.(terminal.ptyId) ?? null }
  )
}

function agentFacts(
  rows: readonly AgentStatusIpcPayload[],
  foregroundAgent: string | null
): WslMovePaneFacts['agent'] | undefined {
  const current = rows
    .filter((row) => !row.providerSessionOnly)
    .reduce<AgentStatusIpcPayload | undefined>(
      (latest, row) => (!latest || row.receivedAt > latest.receivedAt ? row : latest),
      undefined
    )
  if (!current) {
    return undefined
  }
  const { agentType, providerSession } = current
  const resumable =
    isResumableTuiAgent(agentType) &&
    providerSession !== undefined &&
    getAgentResumeArgv(agentType, providerSession) !== null
  return {
    state: current.state,
    resumable,
    ownsForeground: agentType !== undefined && foregroundAgent === agentType
  }
}

function workspaceMatcher(scope: WslMoveTerminalScope): (id: string | null) => boolean {
  const ids = new Set([...scope.workspaceIds, ...scope.workspaceKeys])
  return (id) => id !== null && ids.has(id)
}
