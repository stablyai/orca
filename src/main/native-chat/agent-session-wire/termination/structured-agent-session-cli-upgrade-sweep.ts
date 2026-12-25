import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { StructuredAgentSessionCurrentWorkHost } from '../observations/structured-agent-session-host-current-work'
import type { AgentSessionIdleConfirmation } from '../providers/structured-agent-session-adapter'
import type { JournalWorkAnswer } from '../../agent-session-journal/current-work/journal-work-read'

type RunningChild = NonNullable<StructuredAgentSessionHostSession['child']>
export type IdleEviction =
  | 'idle-sweep'
  | 'idle-release'
  | 'outside-history-refresh'
  | 'cli-upgrade-sweep'

export const STRUCTURED_AGENT_SESSION_CLI_UPGRADE_SWEEP_GRACE_MS = 60_000

export type StructuredAgentSessionIdleSweepDeps = {
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession> & {
    lastActivityAt: (sessionId: string) => number | undefined
    touch: (sessionId: string) => void
  }
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  now: () => number
  isDisposed: () => boolean
  deliveryActive: (sessionId: string) => boolean
  /** Includes provider work not yet recorded. */
  childWorkOpen: (sessionId: string) => boolean
  hasOpenDispatch: (sessionId: string) => boolean
  /** Provider-retained, unanswered sends. */
  providerHoldsDispatch: (sessionId: string) => boolean
  /** Provider-declared background work, asked fresh before a running child's idle stop. */
  confirmIdle: (sessionId: string) => Promise<AgentSessionIdleConfirmation> | undefined
  /** A provider schedule soon starts a turn, which stopping the child would lose. */
  awaitsSchedule?: (sessionId: string, now: number) => boolean
  /** Settle provider child work whose process exited or idle hold elapsed, before checking childWorkOpen. */
  reconcileStaleChildWork?: (sessionId: string) => boolean
  /** Lightweight stat-only check for whether a live child's CLI binary was replaced on disk; never spawns subprocesses. */
  isCliBinaryOutdated?: (sessionId: string) => Promise<boolean> | boolean
  /** Quiet grace period after last activity before sweeping an idle child whose CLI binary upgraded. */
  cliUpgradeSweepGraceMs?: number
  /** Bounded wait for provider writes already admitted; never rejects. */
  drainProviderEvidence: (sessionId: string) => Promise<unknown>
  store: StructuredAgentSessionCurrentWorkHost['store']
  /** Already inside nonreentrant session serialization; decide again at the point of close. */
  stopAgent: (sessionId: string, evictedBy: IdleEviction, onlyIf?: () => boolean) => Promise<void>
  stopStartingAgent: (sessionId: string) => Promise<void>
  /** Whether the start's own deadline, which runs on awake time, still times this child. */
  startTimed: (sessionId: string, child: RunningChild) => boolean
  closeConversation: (sessionId: string) => Promise<boolean>
  logger: StructuredAgentSessionLogger
  intervalMs?: number
  /** Read every tick so a settings change applies without a restart; null never stops a chat. */
  idleMs?: () => number | null
  /** A client is subscribed to the chat; an early release leaves it to the window. */
  viewed?: (sessionId: string) => boolean
  /** Optional periodic hook piggybacked on the sweep tick (e.g. daily quiet bot-chat close). */
  onTick?: (now: number) => Promise<void> | void
}

export type StructuredAgentSessionChildWorkReads = {
  /** Ended-generation turns/prompts cannot retain children; null means no held conversation. */
  currentWork: () => Promise<JournalWorkAnswer<'child-work'> | null>
  /** Provider evidence; bounded stores may have refused a record. */
  childWorkOpen: () => boolean
  /** Open non-agent child work (background commands, monitors, workflows) that runs without model calls. */
  nonAgentChildWorkOpen?: () => boolean
  /** Orchestration dispatch custody; omitted when only live child-process work blocks eviction. */
  hasOpenDispatch?: () => boolean
  providerHoldsDispatch: () => boolean
}

/** Check turn, child, dispatch, held-send and prompt work without building a snapshot. */
export function structuredAgentSessionChildHasOpenWork(
  reads: Omit<StructuredAgentSessionChildWorkReads, 'currentWork'>,
  work: JournalWorkAnswer<'child-work'> | null
): boolean {
  return (
    work?.activeTurn === true ||
    reads.childWorkOpen() ||
    reads.hasOpenDispatch?.() === true ||
    reads.providerHoldsDispatch() ||
    work?.actionablePrompt === true
  )
}

/** Stat-only check for retiring an idle child whose CLI binary was replaced on disk. */
export async function isIdleChildCliBinaryOutdated(input: {
  releasing: boolean
  child: RunningChild | null
  idleForMs: number
  graceMs: number | undefined
  awaitsSchedule: boolean
  check: ((sessionId: string) => Promise<boolean> | boolean) | undefined
  sessionId: string
}): Promise<boolean> {
  if (
    input.releasing ||
    !input.child ||
    input.child.phase === 'starting' ||
    input.child.close ||
    input.idleForMs < (input.graceMs ?? STRUCTURED_AGENT_SESSION_CLI_UPGRADE_SWEEP_GRACE_MS) ||
    input.awaitsSchedule ||
    !input.check
  ) {
    return false
  }
  try {
    return (await input.check(input.sessionId)) === true
  } catch {
    return false
  }
}
