// The setup cards Orca writes into a bot's chat as its Google setup run moves. Each is written once,
// on the change that calls for it; the card then draws from the run, so it locks and updates itself.
import {
  googleSetupCardBody,
  googleSetupCardKey,
  type GoogleSetupCardRef
} from '../../shared/google/google-setup-card'
import {
  GOOGLE_SETUP_STEPS,
  googleSetupAwaitsPath,
  googleSetupStepIsPersonsTurn,
  type GoogleSetupRun,
  type GoogleSetupStep
} from '../../shared/google/google-setup-run'
import { writeInChat, writeInChatConfirmed } from '../bots/bot-chat-status-line'
import { googleSetupRuns } from './google-setup-runs'

function answered(run: GoogleSetupRun | null, card: 'path' | 'services' | 'account'): boolean {
  return run?.answers[card] !== undefined
}

/** The cards `next` calls for that `prev` did not; `prev` is null for a new run. */
export function googleSetupCardsDue(
  prev: GoogleSetupRun | null,
  next: GoogleSetupRun
): GoogleSetupCardRef[] {
  const before = prev?.id === next.id ? prev : null
  const ref = (card: GoogleSetupCardRef['card'], step?: GoogleSetupStep): GoogleSetupCardRef => ({
    botId: next.botId,
    runId: next.id,
    card,
    ...(step ? { step } : {})
  })
  if (!before) {
    if (next.state !== 'running') {
      return []
    }
    // Start over keeps the owner's path and services, so it picks up after them.
    if (!answered(next, 'path') || next.mode === 'unchosen') {
      return [ref('path')]
    }
    return [answered(next, 'services') ? ref('progress') : ref('services')]
  }
  if (next.state === 'done') {
    return before.state === 'done' ? [] : [ref('connected')]
  }
  // A stopped setup gets a fresh progress card at the bottom of the chat, with Continue.
  if (next.state === 'failed') {
    return before.state === 'failed' ? [] : [ref('progress')]
  }
  if (next.state !== 'running') {
    return []
  }
  const due: GoogleSetupCardRef[] = []
  const path = next.answers.path?.values[0]
  const imported = path === 'import'
  if (!answered(before, 'path') && answered(next, 'path') && !imported) {
    due.push(next.answers.services ? ref('progress') : ref('services'))
  }
  if (!answered(before, 'services') && answered(next, 'services') && answered(next, 'path')) {
    due.push(ref('progress'))
  }
  if ((next.accounts?.length ?? 0) > 1 && !before.accounts?.length && !answered(next, 'account')) {
    due.push(ref('account'))
  }
  for (const step of GOOGLE_SETUP_STEPS) {
    if (
      step !== 'connect' &&
      googleSetupStepIsPersonsTurn(next, step) &&
      !googleSetupStepIsPersonsTurn(before, step)
    ) {
      due.push(ref('step', step))
    }
  }
  const clientDone = (run: GoogleSetupRun): boolean => {
    const status = run.steps.client?.status
    return status === 'done' || status === 'skipped'
  }
  if (clientDone(next) && !clientDone(before)) {
    due.push(ref('connect'))
  }
  // The key went missing: the progress card's Make a new key goes where the owner is looking.
  if (next.keyMissed && !before.keyMissed && !clientDone(next)) {
    due.push(ref('progress'))
  }
  return due
}

/** The card that holds what the owner must press now, or null while the setup isn't waiting on them. */
export function googleSetupWaitingCard(run: GoogleSetupRun): GoogleSetupCardRef | null {
  if (run.state !== 'running') {
    return null
  }
  const ref = { botId: run.botId, runId: run.id }
  const client = run.steps.client?.status
  const clientDone = client === 'done' || client === 'skipped'
  // A missed key's Make a new key and Import a key file are on the progress card, never a step card,
  // even while the key step is the person's own.
  if (run.keyMissed && !clientDone) {
    return { ...ref, card: 'progress' }
  }
  const handed = GOOGLE_SETUP_STEPS.find(
    (step) => googleSetupStepIsPersonsTurn(run, step) && step !== 'connect'
  )
  if (handed) {
    return { ...ref, card: 'step', step: handed }
  }
  if (clientDone) {
    return { ...ref, card: 'connect' }
  }
  return googleSetupAwaitsPath(run) ? { ...ref, card: 'path' } : null
}

/** Whether returning to a running setup should bring a non-path waiting card back to the bottom. */
export function googleSetupResumesWaitingCard(run: GoogleSetupRun): boolean {
  const waiting = googleSetupWaitingCard(run)
  return waiting !== null && waiting.card !== 'path'
}

// The run revision each run's waiting card was last written again at, so a bot that keeps asking
// before its owner does anything doesn't fill the chat with copies.
// Keyed by bot, so it holds one entry per bot rather than one per run ever started.
const rewrittenAt = new Map<string, { runId: string; revision: number }>()
const inFlightRewrites = new Map<string, Promise<boolean>>()

/** The live copy of `run` when it is still the bot's run, never a replacement started meanwhile. */
export function currentGoogleSetupRun(run: GoogleSetupRun): GoogleSetupRun {
  const latest = googleSetupRuns().get(run.botId)
  return latest?.id === run.id ? latest : run
}

/**
 * Writes the waiting card again at the bottom of the chat, once per run revision: the copy higher up
 * may be screens away by now. Older copies go quiet only after the replacement is written.
 */
export async function rewriteGoogleSetupWaitingCard(
  chatSessionId: string | undefined,
  run: GoogleSetupRun
): Promise<boolean> {
  const target = currentGoogleSetupRun(run)
  const card = googleSetupWaitingCard(target)
  const last = rewrittenAt.get(run.botId)
  // No chat to write in: stamping a copy no one sees would quiet the one already there.
  if (
    !chatSessionId ||
    !card ||
    (last?.runId === run.id &&
      (last.revision === run.revision || last.revision === target.revision))
  ) {
    return false
  }
  const key = googleSetupCardKey(card)
  const flightKey = `${run.botId}:${run.id}:${key}`
  const existingFlight = inFlightRewrites.get(flightKey)
  if (existingFlight) {
    return await existingFlight
  }
  const copies = target.cardCopies ?? {}
  const expectedPrevCopy = key in copies ? copies[key] : -1
  const nextCopy = expectedPrevCopy >= 0 ? expectedPrevCopy + 1 : 0
  const stamped = nextCopy > 0 ? { ...card, copy: nextCopy } : card
  const flight = (async (): Promise<boolean> => {
    try {
      const written = await writeInChatConfirmed(
        chatSessionId,
        googleSetupCardBody(stamped),
        'google-setup'
      )
      if (!written) {
        return false
      }
      const latest = googleSetupRuns().get(run.botId)
      const latestWaiting = latest?.id === run.id ? googleSetupWaitingCard(latest) : null
      if (
        latest?.id !== run.id ||
        !latestWaiting ||
        googleSetupCardKey(latestWaiting) !== key ||
        (latest.cardCopies?.[key] ?? -1) !== expectedPrevCopy
      ) {
        return false
      }
      googleSetupRuns().stampCards(run.botId, [card])
      // Stamping is itself a change; the next ask on this same run sees its revision and writes nothing.
      rewrittenAt.set(run.botId, {
        runId: run.id,
        revision: googleSetupRuns().get(run.botId)?.revision ?? latest.revision
      })
      return true
    } finally {
      inFlightRewrites.delete(flightKey)
    }
  })()
  inFlightRewrites.set(flightKey, flight)
  return await flight
}

/** Writes the cards a change calls for into the bot's chat and returns them; a failed write is
 *  logged, never thrown. */
export function writeGoogleSetupCards(
  chatSessionId: string | undefined,
  prev: GoogleSetupRun | null,
  next: GoogleSetupRun
): GoogleSetupCardRef[] {
  const due = googleSetupCardsDue(prev, next)
  if (due.length === 0) {
    return []
  }
  for (const ref of googleSetupRuns().stampCards(next.botId, due)) {
    writeInChat(chatSessionId, googleSetupCardBody(ref), 'google-setup')
  }
  return due
}
