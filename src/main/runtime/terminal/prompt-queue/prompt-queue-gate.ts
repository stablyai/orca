import { dispatchPromptQueueItem } from './prompt-queue-dispatch'
import { orphanItemsNotBoundTo, sameBinding, type PromptQueueBinding } from './prompt-queue-state'
import {
  pauseQueue,
  RECHECK_MS,
  setQueueWaiting,
  sleepQueue,
  waitForReady,
  waitReasonOf,
  type PromptQueueDriver,
  type QueueEntry,
  type StepOutcome
} from './prompt-queue-entry'

/** Sends the head item only when its own session is in front, nothing holds input and the agent's
 *  idle evidence settled; otherwise says why and waits for the next edge or bounded recheck. */
export async function stepPromptQueueGate(
  driver: PromptQueueDriver,
  entry: QueueEntry
): Promise<StepOutcome> {
  const { host } = driver
  const queue = entry.record
  reconcilePromptQueueBindings(driver, entry)
  if (queue.paused) {
    setQueueWaiting(driver, entry, null)
    return 'idle'
  }
  const head = queue.items.find((item) => item.state === 'pending')
  if (!head) {
    setQueueWaiting(driver, entry, null)
    return 'idle'
  }
  if (queue.editing) {
    setQueueWaiting(driver, entry, 'editing')
    return 'idle'
  }
  const target = host.resolvePane(queue.paneKey)
  const session = target ? host.readSession(target) : ({ kind: 'disconnected' } as const)
  if (!target || session.kind === 'disconnected') {
    pauseQueue(driver, entry, 'disconnected')
    return 'idle'
  }
  if (
    session.kind === 'no-agent' &&
    !session.shellInFront &&
    head.binding.ptyId === target.ptyId &&
    head.binding.agentEpoch === session.agentEpoch
  ) {
    // Recognition can lag a restore or a title change; nothing proves the session ended yet.
    setQueueWaiting(driver, entry, 'agent-unrecognized')
    await sleepQueue(entry, RECHECK_MS)
    return 'again'
  }
  const current = session.kind === 'agent' ? session.binding : null
  if (!current || !sameBinding(head.binding, current)) {
    orphanItemsNotBoundTo(queue, current)
    pauseQueue(driver, entry, 'binding-lost')
    return 'again'
  }
  const blocker = host.readBlocker(target)
  if (blocker && blocker.kind !== 'busy') {
    setQueueWaiting(driver, entry, waitReasonOf(blocker))
    await sleepQueue(entry, RECHECK_MS)
    return 'again'
  }
  setQueueWaiting(driver, entry, blocker ? 'agent-busy' : null)
  const ready = await waitForReady(driver, entry, target)
  if (ready !== 'ready') {
    if (ready === 'blocked') {
      setQueueWaiting(driver, entry, 'approval')
      await sleepQueue(entry, RECHECK_MS)
    }
    return 'again'
  }
  // The wait settled on idle evidence; everything else is checked again at the last moment.
  if (
    queue.paused ||
    queue.editing ||
    queue.items.find((item) => item.state === 'pending') !== head
  ) {
    return 'again'
  }
  const late = host.readBlocker(target)
  if (late) {
    setQueueWaiting(driver, entry, waitReasonOf(late))
    await sleepQueue(entry, RECHECK_MS)
    return 'again'
  }
  await dispatchPromptQueueItem(driver, entry, head, target, current)
  return 'again'
}

/** Pending items of a session that provably ended can never be sent, even while paused. */
function reconcilePromptQueueBindings(driver: PromptQueueDriver, entry: QueueEntry): void {
  const queue = entry.record
  const pending = queue.items.filter((item) => item.state === 'pending')
  if (pending.length === 0) {
    return
  }
  const target = driver.host.resolvePane(queue.paneKey)
  if (!target) {
    return
  }
  const session = driver.host.readSession(target)
  let current: PromptQueueBinding | null
  if (session.kind === 'agent') {
    current = session.binding
  } else if (
    session.kind === 'exited' ||
    session.kind === 'unsupported-agent' ||
    (session.kind === 'no-agent' &&
      (session.shellInFront ||
        pending.some((item) => item.binding.agentEpoch !== session.agentEpoch)))
  ) {
    current = null
  } else {
    return
  }
  if (orphanItemsNotBoundTo(queue, current)) {
    driver.changed(entry)
    if (!queue.paused || queue.paused === 'user') {
      queue.paused = 'binding-lost'
    }
  }
}
