import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeTerminalWaitBlockedReason } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { tuiAgentArgsBypassPermissions } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import type { AgentStartupShell } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { hookAuthority } from '../../agent-state-rules/agent-state-rules-engine'
import {
  selectFreshExplicitAgentStatusRow,
  type HookRowSelectionOptions
} from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { terminalHostConnectionMatches } from '../../orchestration/workers/transcripts/worker-provider-session'
import {
  hookLeadTurnState,
  type HookTurnState
} from '../../../../shared/agent-status/lifecycle/hook-lead-turn-state'
import { tailLineAt, type TerminalTailLineSource } from '../output/tail/terminal-tail-state'
import { isLeadDoneUnderMonitoring } from '../../../../shared/agent-status/lifecycle/agent-lead-status-fold'

/** The main agent's hook turn plus permission-arbiter blocked verdict, with a generic prompt for hook waits lacking recognized text. */
export type TuiIdleHookTurn = {
  state: HookTurnState
  /** Reads the pane's text, so only a lane that ranks it should ask. */
  readBlockedReason: () => RuntimeTerminalWaitBlockedReason | null
  taskWakeupPending?: true
  /** Claude's lead ended its turn and only background shells it left keep it reporting work. */
  backgroundHold?: true
  /** When a fresh `done`'s turn has had time to paint its last frame. */
  finalFrameAt?: number
}

// Why: Codex runs its Stop hook before it paints the turn's last frame, which can be its plan menu.
const TURN_END_FINAL_FRAME_MS = 750
// Why: Codex opens its plan menu only after a turn that rendered a proposed plan; no hook field says so.
const CODEX_PROPOSED_PLAN_HEADER = 'Proposed Plan'

/** Scans newest-first so the common hit (this turn's plan) returns early. */
export function retainedTailIncludes(
  lines: TerminalTailLineSource,
  partialLine: string,
  text: string
): boolean {
  if (partialLine.includes(text)) {
    return true
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    if (tailLineAt(lines, i).includes(text)) {
      return true
    }
  }
  return false
}

type TuiIdleHookTurnRead = HookRowSelectionOptions & {
  agent: TuiAgent
  handles: Iterable<string>
  paneKeys: Iterable<string>
  hookRows: readonly AgentStatusIpcPayload[]
  connectionId?: string | null
  wslDistro?: string | null
  launchToken?: string | null
  /** Launched agent CLI args, used to recognize auto-approved bypass-mode permission hooks. */
  launchArgs?: string
  titleObservedAtEpochMs?: number | null
  hasExplicitIdleTitle?: boolean
  /** When the PTY respawned: every row from before it is the previous process's. */
  respawnedAt?: number
  /** When input last reached the pane, typed or sent: a `done` from before it cannot speak for
   *  the turn that input may have started (or the agent it restarted), whose first hook can still
   *  be in flight. */
  lastInputAt?: number | null
  /** Whether the pane's retained output holds `text`; read only while a fresh `done` may precede a menu. */
  tailIncludes?: (text: string) => boolean
  /** The existing permission arbiter, given the turn as the pane's explicit status. */
  resolveBlockedText(
    status: HookTurnState,
    row: AgentStatusIpcPayload
  ): RuntimeTerminalWaitBlockedReason | null
}

const STARTUP_SHELLS: readonly AgentStartupShell[] = ['posix', 'powershell', 'cmd']

function isAutoApprovedAntigravityPermissionRow(
  agent: TuiAgent,
  row: Pick<AgentStatusIpcPayload, 'state' | 'toolName'>,
  launchArgs: string | undefined
): boolean {
  return (
    agent === 'antigravity' &&
    row.state === 'waiting' &&
    row.toolName === 'ask_permission' &&
    Boolean(launchArgs) &&
    STARTUP_SHELLS.every((shell) => tuiAgentArgsBypassPermissions('antigravity', launchArgs, shell))
  )
}

export type HookTurnRowRead = Pick<
  TuiIdleHookTurnRead,
  'agent' | 'handles' | 'paneKeys' | 'hookRows' | 'launchToken' | 'launchArgs' | 'respawnedAt'
>

function selectCurrentHookRow(
  read: HookTurnRowRead,
  options: HookRowSelectionOptions = {}
): AgentStatusIpcPayload | null {
  const row = selectFreshExplicitAgentStatusRow(read, options)
  if (
    !row ||
    row.agentType !== read.agent ||
    row.receivedAt < (read.respawnedAt ?? -1) ||
    (read.launchToken && row.launchToken && row.launchToken !== read.launchToken) ||
    // Antigravity OSC 7501 blocked:auth belongs to tui-idle's sign-in grace lane, not prompt waits.
    (read.agent === 'antigravity' && row.state === 'blocked' && row.programStatus?.kind === 'auth')
  ) {
    return null
  }
  return row
}

/** Hook-only check (no tail-text scan) for an open permission/interactive-prompt wait on this incarnation. */
export function hasFreshHookPermissionState(read: HookTurnRowRead): boolean {
  const row = selectCurrentHookRow(read)
  return (
    row !== null &&
    !isAutoApprovedAntigravityPermissionRow(read.agent, row, read.launchArgs) &&
    hookLeadTurnState(row) === 'permission'
  )
}

function hookPredatesInput(read: TuiIdleHookTurnRead, row: AgentStatusIpcPayload): boolean {
  const inputAt = read.lastInputAt ?? -1
  if (row.receivedAt < inputAt) {
    return true
  }
  if (read.agent !== 'qoder' && read.agent !== 'qoder-cn') {
    return false
  }
  // A replay can arrive after the answer. Some spool writers only date the question to the second.
  const at = row.evidenceObservedAt ?? row.receivedAt
  return at % 1000 === 0 ? at + 1000 <= inputAt : at < inputAt
}

/** Read the freshest pane/handle-joined hook row for this agent and process; unjoinable, stale or foreign rows leave other lanes to decide. */
export function readTuiIdleHookTurn(read: TuiIdleHookTurnRead): TuiIdleHookTurn | null {
  const row = selectCurrentHookRow(read, read) ?? readClaudeBackgroundHoldRow(read)
  if (!row || isAutoApprovedAntigravityPermissionRow(read.agent, row, read.launchArgs)) {
    return null
  }
  const state = hookLeadTurnState(row)
  const predatesInput = hookPredatesInput(read, row)
  if (state === null || (state === 'done' && predatesInput)) {
    return null
  }
  // Why the hook alone blocks: a question or custom modal paints no dialog text the arbiter knows,
  // and these hooks report its answer. Input since may have answered it before the hook arrived.
  const taskWakeupPending =
    read.agent === 'claude' &&
    row.state !== 'done' &&
    (row.claudeTaskWakeupPending === 'notification' ||
      (row.claudeTaskWakeupPending === 'finishing-turn' &&
        !(
          read.hasExplicitIdleTitle &&
          typeof read.titleObservedAtEpochMs === 'number' &&
          read.titleObservedAtEpochMs > (row.turnStartedAt ?? row.receivedAt)
        ))) &&
    row.observation?.origin === 'hook' &&
    row.providerSession?.key === 'session_id' &&
    terminalHostConnectionMatches(row.connectionId, read.connectionId ?? null, read.wslDistro) &&
    (!read.launchToken || row.launchToken === read.launchToken)
  const finalFrameAt = row.receivedAt + TURN_END_FINAL_FRAME_MS
  const finalFramePending =
    state === 'done' &&
    hookAuthority(read.agent) === 'turn-end' &&
    Date.now() < finalFrameAt &&
    read.tailIncludes?.(CODEX_PROPOSED_PLAN_HEADER) === true
  // A replay keeps the earlier evidence time, not its arrival, so a hold seen before the last input stays behind it.
  const backgroundHold =
    read.agent === 'claude' &&
    isLeadDoneUnderMonitoring(row) &&
    (row.evidenceObservedAt ?? row.receivedAt) >= (read.lastInputAt ?? -1)
  return {
    state,
    ...(taskWakeupPending ? { taskWakeupPending: true as const } : {}),
    ...(backgroundHold ? { backgroundHold: true as const } : {}),
    ...(finalFramePending ? { finalFrameAt } : {}),
    readBlockedReason: () =>
      read.resolveBlockedText(state, row) ??
      (state === 'permission' && !predatesInput ? 'agent-interactive-prompt' : null)
  }
}

/** A turn end stays true until the agent's next report, so a long watch's row outlives the freshness window. */
function readClaudeBackgroundHoldRow(read: TuiIdleHookTurnRead): AgentStatusIpcPayload | null {
  if (read.agent !== 'claude') {
    return null
  }
  const row = selectCurrentHookRow(read, { ignoreStaleness: true })
  // An aged row must still be this launch's, on this host connection.
  return row &&
    isLeadDoneUnderMonitoring(row) &&
    terminalHostConnectionMatches(row.connectionId, read.connectionId ?? null, read.wslDistro) &&
    (!read.launchToken || row.launchToken === read.launchToken)
    ? row
    : null
}

/** The tui-idle verdicts the hook lane can reach (a subset of `TuiIdleVerdict`). */
type TuiIdleHookVerdict =
  | { kind: 'ready-strong' }
  | { kind: 'ready-weak' }
  | { kind: 'working' }
  | { kind: 'blocked'; reason: RuntimeTerminalWaitBlockedReason }
  | { kind: 'pending'; quietForeground: 'closed'; recheckAt?: number }

/** Authoritative hooks work headless without window-ready titles (#16095). Arbitrate lingering denied-dialog text against the fresh turn; absent rows leave other tiers. */
export function evaluateHookTurn(
  agent: TuiAgent | null | undefined,
  readHookTurn: () => TuiIdleHookTurn | null
): TuiIdleHookVerdict | null {
  // A ready composer can still owe a task wake-up; only that owner-produced fact vetoes Claude rest.
  if (agent === 'claude') {
    const turn = readHookTurn()
    if (!turn?.taskWakeupPending && !turn?.backgroundHold) {
      return null
    }
    const blockedReason = turn.readBlockedReason()
    if (blockedReason) {
      return { kind: 'blocked', reason: blockedReason }
    }
    // Why the hook decides a hold: Claude reports working until its background shells end, yet its composer is free.
    return turn.taskWakeupPending ? { kind: 'working' } : { kind: 'ready-weak' }
  }
  // Qoder reports an open question before the composer returns. Only the composer proves readiness.
  if (agent === 'qoder' || agent === 'qoder-cn') {
    const turn = readHookTurn()
    const reason = turn?.state === 'permission' ? turn.readBlockedReason() : null
    return reason ? { kind: 'blocked', reason } : null
  }
  const authority = hookAuthority(agent)
  if (authority === 'identity-only') {
    return null
  }
  const turn = readHookTurn()
  // Why turn-end defaults to done-only: Codex/DSH approvals may be auto-reviewed or answered
  // without a hook, and an unposted turn end leaves any turn-end agent working forever.
  // Antigravity's PreToolUse feedback tools and OSC 7501 blocks clear symmetrically on PostToolUse/Stop.
  const preserveTurnEndPermission = agent === 'antigravity'
  if (
    authority === 'turn-end' &&
    turn?.state !== 'done' &&
    !(preserveTurnEndPermission && turn?.state === 'permission')
  ) {
    return null
  }
  const blockedReason = turn?.readBlockedReason()
  if (blockedReason) {
    return { kind: 'blocked', reason: blockedReason }
  }
  switch (turn?.state) {
    case undefined:
      return null
    case 'done':
      return turn.finalFrameAt
        ? { kind: 'pending', quietForeground: 'closed', recheckAt: turn.finalFrameAt }
        : { kind: 'ready-strong' }
    case 'working':
      return { kind: 'working' }
    case 'permission':
      // Why pending: input after the wait opened may have answered it; the next hook decides.
      return { kind: 'pending', quietForeground: 'closed' }
  }
}
