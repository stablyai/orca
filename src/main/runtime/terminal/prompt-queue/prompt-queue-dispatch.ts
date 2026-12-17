import type { TerminalPromptQueueWaitReason } from '../../../../shared/terminal/prompt-queue/terminal-prompt-queue-contract'
import type { RuntimeTerminalSend } from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { PromptQueueTarget } from './prompt-queue-host'
import {
  sameBinding,
  type PromptQueueBinding,
  type PromptQueueItemRecord
} from './prompt-queue-state'
import {
  markFlightUncertain,
  RECHECK_MS,
  SEND_CANCELLED,
  setQueueWaiting,
  sleepQueue,
  type Flight,
  type PromptQueueDriver,
  type QueueEntry
} from './prompt-queue-entry'

/** Hands one item to the agent through the shared prompt writer, exactly once. A refusal before
 *  any byte puts it back; a write that may have landed without proof stops the queue instead. */
export async function dispatchPromptQueueItem(
  driver: PromptQueueDriver,
  entry: QueueEntry,
  item: PromptQueueItemRecord,
  target: PromptQueueTarget,
  binding: PromptQueueBinding
): Promise<void> {
  const { host } = driver
  const queue = entry.record
  const flight: Flight = {
    item,
    binding,
    target,
    phase: 'sending',
    maybeWritten: false,
    baseline: null,
    enteredAt: null,
    enterOutputSequence: null,
    turnStartedAt: null
  }
  const before = host.readActivity(target)
  item.state = 'sending'
  entry.flight = flight
  setQueueWaiting(driver, entry, null)
  driver.changed(entry)
  let result: RuntimeTerminalSend | null = null
  let failure: unknown = null
  try {
    result = await host.send(target, item.text, {
      requestId: item.id,
      expectedBinding: { ptyId: binding.ptyId, processIncarnation: binding.processIncarnation },
      beforeFirstWrite: () => {
        if (flight.maybeWritten) {
          return
        }
        // The writer fences the process; only this read sees an agent relaunched in the same shell.
        const session = host.readSession(target)
        if (
          entry.disposed ||
          queue.paused ||
          queue.editing ||
          !queue.items.includes(item) ||
          session.kind !== 'agent' ||
          !sameBinding(session.binding, binding) ||
          host.readBlocker(target)
        ) {
          throw new Error(SEND_CANCELLED)
        }
        flight.maybeWritten = true
      },
      onSubmitWritten: () => {
        flight.enteredAt = host.now()
        flight.enterOutputSequence = host.readScreen(target.ptyId).outputSequence
      },
      onInputAccepted: (send) => {
        const prompt = send.prompt
        if (prompt?.submit && 'withheldFor' in prompt.submit) {
          return
        }
        flight.phase = 'submitted'
        flight.baseline = prompt
          ? {
              workingSequence: prompt.baselineWorkingSequence,
              explicitWorkingStartedAt: prompt.baselineExplicitWorkingStartedAt ?? null,
              permissionSequence: prompt.baselinePermissionSequence ?? before.permissionSequence
            }
          : before
        item.state = 'running'
        driver.changed(entry)
      }
    })
  } catch (error) {
    failure = error
  }
  if (entry.disposed) {
    return
  }
  const prompt = result?.prompt
  if (prompt?.submit && 'withheldFor' in prompt.submit) {
    markFlightUncertain(driver, entry, flight, 'submit-withheld')
    return
  }
  if (flight.phase !== 'sending') {
    // Enter went in; a lost observation only means the flight judge decides.
    if (prompt?.stages.includes('turn_started')) {
      flight.phase = 'turn'
      flight.turnStartedAt = host.now()
    }
    flight.enteredAt ??= host.now()
    return
  }
  if (failure !== null || result?.accepted === false) {
    if (flight.maybeWritten && failure !== null) {
      markFlightUncertain(driver, entry, flight, 'write-unknown')
      return
    }
    // Refused before any byte: the item simply waits again.
    item.state = 'pending'
    entry.flight = null
    setQueueWaiting(driver, entry, refusalWaitReason(result, failure))
    driver.changed(entry)
    if (!(failure instanceof Error && failure.message === SEND_CANCELLED)) {
      await sleepQueue(entry, RECHECK_MS)
    }
    return
  }
  // Accepted without an input-accepted receipt: only an unsupported observer does that.
  flight.phase = 'submitted'
  flight.baseline = before
  flight.enteredAt ??= host.now()
  flight.enterOutputSequence ??= before.outputSequence
  item.state = 'running'
  driver.changed(entry)
}

function refusalWaitReason(
  result: RuntimeTerminalSend | null,
  failure: unknown
): TerminalPromptQueueWaitReason {
  if (result?.refusedReason === 'permission' || result?.refusedReason === 'approval-unseen') {
    return 'approval'
  }
  if (result?.refusedReason === 'no-agent') {
    return 'agent-unrecognized'
  }
  return failure instanceof Error && failure.message === 'agent_prompt_blocked'
    ? 'approval'
    : 'not-ready'
}
