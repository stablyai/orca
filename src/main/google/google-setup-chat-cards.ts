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
import { writeInChatChecked } from '../bots/bot-chat-status-line'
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
  if (googleSetupAwaitsPath(run)) {
    return { ...ref, card: 'path' }
  }
  // The path is answered and the services question is the owner's: its answer wakes the bot, so no
  // step has started yet.
  const started = GOOGLE_SETUP_STEPS.some(
    (step) => (run.steps[step]?.status ?? 'pending') !== 'pending'
  )
  return run.answers.path &&
    !run.answers.services &&
    run.answers.path.values[0] !== 'import' &&
    !started
    ? { ...ref, card: 'services' }
    : null
}

// The run revision each run's waiting card was last written again at, so a bot that keeps asking
// before its owner does anything doesn't fill the chat with copies.
// Keyed by bot, so it holds one entry per bot rather than one per run ever started.
const rewrittenAt = new Map<string, { runId: string; revision: number; chat: string }>()

// The copy of each card written into the chat each bot's run is in, so a chat that never got one (a
// Home Chat replaced mid-setup) is told apart from one that did, and a copy that did not land is
// told apart from one that did. Not kept across a restart: the first call then writes one copy, and
// older copies go quiet.
type CardsIn = {
  runId: string
  chat: string
  cards: Map<string, { copy: number; write: number }>
}
const cardsIn = new Map<string, CardsIn>()
let writes = 0

/** Writes a card and records its copy; one that didn't land is forgotten, back to the copy that did
 *  before it, so the next call writes it again. A late failure of an older write leaves a newer
 *  record as it is. */
function writeCard(
  chatSessionId: string | undefined,
  card: GoogleSetupCardRef,
  botId: string,
  runId: string
): void {
  if (!chatSessionId) {
    return
  }
  let record = cardsIn.get(botId)
  if (record?.runId !== runId || record.chat !== chatSessionId) {
    record = { runId, chat: chatSessionId, cards: new Map() }
    cardsIn.set(botId, record)
  }
  const key = googleSetupCardKey(card)
  const write = ++writes
  const before = record.cards.get(key)
  record.cards.set(key, { copy: card.copy ?? 0, write })
  const mine = record
  void writeInChatChecked(chatSessionId, googleSetupCardBody(card), 'google-setup').then(
    (landed) => {
      if (landed || mine.cards.get(key)?.write !== write) {
        return
      }
      if (before) {
        mine.cards.set(key, before)
      } else {
        mine.cards.delete(key)
      }
      rewrittenAt.delete(botId)
    }
  )
}

/**
 * Writes the waiting card again at the bottom of the chat, once per run revision: the copy higher up
 * may be screens away by now. Older copies go quiet on their own.
 */
export function rewriteGoogleSetupWaitingCard(
  chatSessionId: string | undefined,
  run: GoogleSetupRun
): void {
  const card = googleSetupWaitingCard(run)
  const last = rewrittenAt.get(run.botId)
  // No chat to write in: stamping a copy no one sees would quiet the one already there.
  if (
    !chatSessionId ||
    !card ||
    (last?.runId === run.id && last.revision === run.revision && last.chat === chatSessionId)
  ) {
    return
  }
  const [stamped] = googleSetupRuns().stampCards(run.botId, [card])
  // Stamping is itself a change; the next ask on this same run sees its revision and writes nothing.
  rewrittenAt.set(run.botId, {
    runId: run.id,
    revision: googleSetupRuns().get(run.botId)?.revision ?? run.revision,
    chat: chatSessionId
  })
  writeCard(chatSessionId, stamped ?? card, run.botId, run.id)
}

/**
 * The waiting card, written into the chat when none of this run's cards were written there: a Home
 * Chat replaced mid-setup, or a bot picking the run up in it. A chat that has them gets nothing.
 */
export function ensureGoogleSetupWaitingCard(
  chatSessionId: string | undefined,
  run: GoogleSetupRun | null | undefined
): void {
  if (!run || run.state !== 'running' || !chatSessionId) {
    return
  }
  const card = googleSetupWaitingCard(run)
  if (!card) {
    return
  }
  // At the copy the run already names: nothing is saved first, so an interruption cannot leave the
  // run naming a card the journal lacks, and the card an older copy of it keeps working.
  const copy = run.cardCopies?.[googleSetupCardKey(card)] ?? 0
  const there = cardsIn.get(run.botId)
  if (
    there?.runId === run.id &&
    there.chat === chatSessionId &&
    there.cards.get(googleSetupCardKey(card))?.copy === copy
  ) {
    return
  }
  writeCard(chatSessionId, copy > 0 ? { ...card, copy } : card, run.botId, run.id)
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
    writeCard(chatSessionId, ref, next.botId, next.id)
  }
  return due
}
