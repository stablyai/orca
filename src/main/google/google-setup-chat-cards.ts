// The setup cards Orca writes into a bot's chat as its Google setup run moves. Each is written once,
// on the change that calls for it; the card then draws from the run, so it locks and updates itself.
import { googleSetupCardBody, type GoogleSetupCardRef } from '../../shared/google/google-setup-card'
import {
  GOOGLE_SETUP_STEPS,
  googleSetupAwaitsPath,
  googleSetupStepIsPersonsTurn,
  type GoogleSetupRun,
  type GoogleSetupStep
} from '../../shared/google/google-setup-run'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { writeInChatThrough } from '../bots/bot-chat-status-line'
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
  if (
    (!handed || handed === 'account') &&
    !clientDone &&
    !googleSetupAwaitsPath(run) &&
    !run.account &&
    !answered(run, 'account') &&
    (run.accounts?.length ?? 0) > 1
  ) {
    return { ...ref, card: 'account' }
  }
  if (handed) {
    return { ...ref, card: 'step', step: handed }
  }
  if (clientDone) {
    return { ...ref, card: 'connect' }
  }
  if (googleSetupAwaitsPath(run)) {
    return { ...ref, card: 'path' }
  }
  return !answered(run, 'services') && run.cardCopies?.services !== undefined
    ? { ...ref, card: 'services' }
    : null
}

// A replacement Home needs its own copy even when the setup has not advanced.
const latest = new Map<string, { chat: string; runId: string; rewrittenAt?: number }>()

function postCards(
  chat: string,
  run: GoogleSetupRun,
  cards: GoogleSetupCardRef[],
  rewrite = false
): void {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  const copies = googleSetupRuns().stampCards(run.botId, cards)
  const delivery = {
    chat,
    runId: run.id,
    rewrittenAt: rewrite ? googleSetupRuns().get(run.botId)?.revision : undefined
  }
  latest.set(run.botId, delivery)
  const writes = copies.map((card) =>
    writeInChatThrough(host, chat, googleSetupCardBody(card), 'google-setup:')
  )
  void Promise.all(writes).then((results) => {
    if (latest.get(run.botId) !== delivery) {
      return
    }
    if (results.includes(false)) {
      latest.delete(run.botId)
      return
    }
    try {
      googleSetupRuns().rememberCardChat(run.botId, run.id, chat)
    } catch (error) {
      console.warn('[bots] could not remember the Google setup chat', error)
    }
  })
}

export function restoreGoogleSetupCard(chat: string | undefined, run: GoogleSetupRun): void {
  const last = latest.get(run.botId)
  const postedIn = last?.runId === run.id ? last.chat : run.cardChatSessionId
  if (!chat || postedIn === chat || run.state !== 'running') {
    return
  }
  const needsServices =
    run.answers.path && run.answers.path.values[0] !== 'import' && !run.answers.services
  const card: GoogleSetupCardRef = googleSetupWaitingCard(run) ?? {
    botId: run.botId,
    runId: run.id,
    card: needsServices ? 'services' : 'progress'
  }
  postCards(chat, run, [card], true)
}

/** Bring an owner action back to the bottom of the chat once per revision. */
export function rewriteGoogleSetupWaitingCard(
  chatSessionId: string | undefined,
  run: GoogleSetupRun
): void {
  const card = googleSetupWaitingCard(run)
  const last = latest.get(run.botId)
  if (
    !chatSessionId ||
    !card ||
    (last?.runId === run.id && last.chat === chatSessionId && last.rewrittenAt === run.revision)
  ) {
    return
  }
  postCards(chatSessionId, run, [card], true)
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
    restoreGoogleSetupCard(chatSessionId, next)
  } else if (chatSessionId) {
    postCards(chatSessionId, next, due)
  }
  return due
}
