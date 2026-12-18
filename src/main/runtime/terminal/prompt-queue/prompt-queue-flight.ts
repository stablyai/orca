import { TUI_IDLE_QUIESCENCE_MS } from '../wait/terminal-idle-policy'
import type { PromptQueueTarget } from './prompt-queue-host'
import { orphanItemsNotBoundTo, sameBinding } from './prompt-queue-state'
import {
  finishFlight,
  markFlightUncertain,
  NO_RESPONSE_MS,
  pauseQueue,
  RECHECK_MS,
  setQueueWaiting,
  sleepQueue,
  turnStartedSince,
  waitForReady,
  type Flight,
  type PromptQueueDriver,
  type QueueEntry,
  type StepOutcome
} from './prompt-queue-entry'

/** Follows the item in the agent's hands until its turn (or command) provably ended. */
export async function advancePromptQueueFlight(
  driver: PromptQueueDriver,
  entry: QueueEntry,
  flight: Flight
): Promise<StepOutcome> {
  const { host } = driver
  if (flight.phase === 'sending') {
    // The writer still holds it; its own completion re-enters the driver.
    return 'idle'
  }
  const target = host.resolvePane(entry.record.paneKey)
  const session = target ? host.readSession(target) : ({ kind: 'disconnected' } as const)
  if (
    target?.ptyId === flight.target.ptyId &&
    session.kind === 'no-agent' &&
    !session.shellInFront &&
    session.agentEpoch === flight.binding.agentEpoch
  ) {
    // Recognition can drop for a read while the agent runs on; only an exit, a shell or a new epoch ends it.
    setQueueWaiting(driver, entry, 'agent-unrecognized')
    await sleepQueue(entry, RECHECK_MS)
    return 'again'
  }
  if (
    !target ||
    target.ptyId !== flight.target.ptyId ||
    session.kind !== 'agent' ||
    !sameBinding(session.binding, flight.binding)
  ) {
    if (flight.phase === 'turn') {
      finishFlight(driver, entry, flight)
    } else {
      markFlightUncertain(driver, entry, flight, 'disconnected')
    }
    if (session.kind === 'disconnected') {
      pauseQueue(driver, entry, 'disconnected')
    } else {
      orphanItemsNotBoundTo(entry.record, session.kind === 'agent' ? session.binding : null)
      pauseQueue(driver, entry, 'binding-lost')
    }
    return 'again'
  }
  if (flight.phase === 'submitted') {
    if (flight.baseline && turnStartedSince(flight.baseline, host.readActivity(target))) {
      flight.phase = 'turn'
      return 'again'
    }
    return judgePromptQueueCommand(driver, entry, flight, target)
  }
  const blocker = host.readBlocker(target)
  setQueueWaiting(
    driver,
    entry,
    blocker?.kind === 'approval' || blocker?.kind === 'menu' ? 'approval' : 'agent-busy'
  )
  const ready = await waitForReady(driver, entry, target)
  if (ready === 'blocked') {
    setQueueWaiting(driver, entry, 'approval')
    await sleepQueue(entry, RECHECK_MS)
    return 'again'
  }
  if (ready !== 'ready') {
    return 'again'
  }
  const status = host.readActivity(target).status
  if (status === 'working' || status === 'permission') {
    await sleepQueue(entry, RECHECK_MS)
    return 'again'
  }
  // A late hook from the previous turn (Codex restates done after /compact) can read as this
  // turn's end; a working agent keeps painting its timer, so the screen must also be at rest.
  const { lastOutputAt } = host.readScreen(target.ptyId)
  const quietFor = lastOutputAt === null ? Infinity : host.now() - lastOutputAt
  if (quietFor < TUI_IDLE_QUIESCENCE_MS) {
    await sleepQueue(entry, TUI_IDLE_QUIESCENCE_MS - quietFor + 50)
    return 'again'
  }
  // From Enter, not from when the queue noticed the turn: an Esc can land before that.
  const interrupted = host.readTurnInterrupted(target, flight.enteredAt ?? 0)
  finishFlight(driver, entry, flight)
  if (interrupted === true) {
    pauseQueue(driver, entry, 'stopped')
  }
  return 'again'
}

/** A slash command may run without a turn: only post-Enter output, a settled ready screen and an
 *  empty composer prove it ran; a menu hands it to the person; a kept composer or silence is unknown. */
async function judgePromptQueueCommand(
  driver: PromptQueueDriver,
  entry: QueueEntry,
  flight: Flight,
  target: PromptQueueTarget
): Promise<StepOutcome> {
  const { host } = driver
  setQueueWaiting(driver, entry, 'agent-busy')
  const now = host.now()
  const screen = host.readScreen(target.ptyId)
  const printed =
    flight.enterOutputSequence !== null && screen.outputSequence > flight.enterOutputSequence
  if (!printed) {
    const left = NO_RESPONSE_MS - (now - (flight.enteredAt ?? now))
    if (left <= 0) {
      markFlightUncertain(driver, entry, flight, 'no-response')
      return 'again'
    }
    await sleepQueue(entry, Math.min(RECHECK_MS, left))
    return 'again'
  }
  const quietFor = screen.lastOutputAt === null ? 0 : now - screen.lastOutputAt
  if (quietFor < TUI_IDLE_QUIESCENCE_MS) {
    await sleepQueue(entry, TUI_IDLE_QUIESCENCE_MS - quietFor + 50)
    return 'again'
  }
  const blocker = host.readBlocker(target)
  if (blocker?.kind === 'approval' || blocker?.kind === 'menu') {
    finishFlight(driver, entry, flight)
    pauseQueue(driver, entry, 'command-needs-input')
    return 'again'
  }
  if (screen.composerText) {
    markFlightUncertain(driver, entry, flight, 'still-in-composer')
    return 'again'
  }
  if (blocker?.kind === 'busy') {
    // Not busy before Enter, busy after it: the agent took this one as a turn.
    flight.phase = 'turn'
    return 'again'
  }
  const ready = await waitForReady(driver, entry, target)
  if (ready === 'blocked') {
    finishFlight(driver, entry, flight)
    pauseQueue(driver, entry, 'command-needs-input')
    return 'again'
  }
  if (ready !== 'ready') {
    return 'again'
  }
  // The wait can outlast new output or a late turn start; judge only a screen still at rest.
  const after = host.readScreen(target.ptyId)
  if (after.outputSequence !== screen.outputSequence || after.composerText) {
    return 'again'
  }
  if (flight.baseline && turnStartedSince(flight.baseline, host.readActivity(target))) {
    flight.phase = 'turn'
    return 'again'
  }
  finishFlight(driver, entry, flight)
  return 'again'
}
