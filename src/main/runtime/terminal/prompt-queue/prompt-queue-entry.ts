import type {
  TerminalPromptQueuePauseReason,
  TerminalPromptQueueUncertainCause,
  TerminalPromptQueueWaitReason
} from '../../../../shared/terminal/prompt-queue/terminal-prompt-queue-contract'
import { AGENT_PROMPT_EFFECT_TIMEOUT_MS } from '../../../../shared/orchestration/orchestration-timing-budgets'
import type { AgentPromptActivity } from '../input/agent-prompt-submission-verification'
import type {
  PromptQueueBlocker,
  PromptQueueHost,
  PromptQueueReadyWait,
  PromptQueueTarget
} from './prompt-queue-host'
import type {
  PromptQueueBinding,
  PromptQueueItemRecord,
  PromptQueueRecord
} from './prompt-queue-state'

/** Bounded recheck for holds that can lift without an edge (a draft cleared, a dialog answered). */
export const RECHECK_MS = 2000
/** A ready wait re-reads the session this often, so an exit it cannot see still ends it. */
const READY_WAIT_SLICE_MS = 60_000
/** A command that printed nothing this long after Enter is not assumed to have run. */
export const NO_RESPONSE_MS = AGENT_PROMPT_EFFECT_TIMEOUT_MS
export const SEND_CANCELLED = 'prompt_queue_send_cancelled'

export type TurnBaseline = Pick<
  AgentPromptActivity,
  'workingSequence' | 'explicitWorkingStartedAt' | 'permissionSequence'
>

/** The one item a queue has handed to its agent. */
export type Flight = {
  item: PromptQueueItemRecord
  binding: PromptQueueBinding
  target: PromptQueueTarget
  /** sending: before Enter; submitted: Enter written, no turn seen; turn: the agent started on it. */
  phase: 'sending' | 'submitted' | 'turn'
  maybeWritten: boolean
  baseline: TurnBaseline | null
  enteredAt: number | null
  enterOutputSequence: number | null
  turnStartedAt: number | null
}

export type QueueEntry = {
  record: PromptQueueRecord
  flight: Flight | null
  running: boolean
  kicked: boolean
  /** The wait in progress that a change of plan may cut short; never the writer itself. */
  waitAbort: AbortController | null
  disposed: boolean
}

export type StepOutcome = 'again' | 'idle'

/** What the queue's steps need from the engine: the host, and publishing a change. */
export type PromptQueueDriver = {
  readonly host: PromptQueueHost
  /** `structural`: items, order, edits or pause changed, not only the displayed wait reason. */
  changed(entry: QueueEntry, structural?: boolean): void
}

export function pauseQueue(
  driver: PromptQueueDriver,
  entry: QueueEntry,
  reason: TerminalPromptQueuePauseReason
): void {
  const queue = entry.record
  // A stronger reason replaces a person's pause; nothing replaces an unanswered delivery question.
  if (queue.paused === reason || queue.paused === 'uncertain') {
    return
  }
  queue.paused = reason
  queue.waiting = null
  driver.changed(entry)
}

export function setQueueWaiting(
  driver: PromptQueueDriver,
  entry: QueueEntry,
  waiting: TerminalPromptQueueWaitReason | null
): void {
  if (entry.record.waiting === waiting) {
    return
  }
  entry.record.waiting = waiting
  driver.changed(entry, false)
}

export function finishFlight(driver: PromptQueueDriver, entry: QueueEntry, flight: Flight): void {
  const index = entry.record.items.indexOf(flight.item)
  if (index !== -1) {
    entry.record.items.splice(index, 1)
  }
  entry.flight = null
  driver.changed(entry)
}

export function markFlightUncertain(
  driver: PromptQueueDriver,
  entry: QueueEntry,
  flight: Flight,
  cause: TerminalPromptQueueUncertainCause
): void {
  flight.item.state = 'uncertain'
  flight.item.uncertainCause = cause
  entry.flight = null
  pauseQueue(driver, entry, 'uncertain')
  driver.changed(entry)
}

export async function waitForReady(
  driver: PromptQueueDriver,
  entry: QueueEntry,
  target: PromptQueueTarget
): Promise<PromptQueueReadyWait> {
  if (entry.kicked) {
    return 'aborted'
  }
  const controller = new AbortController()
  entry.waitAbort = controller
  try {
    return await driver.host.waitReady(target, controller.signal, READY_WAIT_SLICE_MS)
  } finally {
    if (entry.waitAbort === controller) {
      entry.waitAbort = null
    }
  }
}

/** A recheck the next change of plan cuts short; it never sends anything by itself. */
export function sleepQueue(entry: QueueEntry, ms: number): Promise<void> {
  if (entry.kicked || entry.disposed) {
    return Promise.resolve()
  }
  const controller = new AbortController()
  entry.waitAbort = controller
  return new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      controller.signal.removeEventListener('abort', done)
      if (entry.waitAbort === controller) {
        entry.waitAbort = null
      }
      resolve()
    }
    const timer = setTimeout(done, ms)
    timer.unref?.()
    controller.signal.addEventListener('abort', done, { once: true })
  })
}

export function turnStartedSince(baseline: TurnBaseline, current: AgentPromptActivity): boolean {
  return (
    current.workingSequence > baseline.workingSequence ||
    (current.explicitWorkingStartedAt !== null &&
      current.explicitWorkingStartedAt > (baseline.explicitWorkingStartedAt ?? 0)) ||
    current.status === 'permission' ||
    current.permissionSequence > baseline.permissionSequence
  )
}

export function waitReasonOf(blocker: PromptQueueBlocker): TerminalPromptQueueWaitReason {
  switch (blocker.kind) {
    case 'busy':
      return 'agent-busy'
    case 'approval':
    case 'menu':
      return 'approval'
    case 'draft':
      return 'draft'
    case 'agent-unrecognized':
      return 'agent-unrecognized'
    case 'not-ready':
      return 'not-ready'
  }
}
