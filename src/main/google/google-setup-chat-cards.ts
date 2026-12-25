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
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { writeInChatThrough } from '../bots/bot-chat-status-line'
import { writeReservedSetupCards } from './google-setup-card-delivery'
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
type Delivery = { chat: string; runId: string; rewrittenAt?: number }
const pending = new Map<string, GoogleSetupCardRef>()
const deliveryKey = (chat: string, card: GoogleSetupCardRef): string =>
  JSON.stringify([chat, card.runId, googleSetupCardKey(card)])
const latest = new Map<string, Delivery>()

const releasePending = (key: string, card: GoogleSetupCardRef): void => {
  if (pending.get(key) === card) {
    pending.delete(key)
  }
}

function postCards(
  chat: string,
  run: GoogleSetupRun,
  cards: GoogleSetupCardRef[],
  rewrite = false
): void {
  const runs = googleSetupRuns()
  const copies = runs.stampCards(
    run.botId,
    chat,
    cards.map((card) => {
      const writing = pending.get(deliveryKey(chat, card))
      return writing ? { ...writing, copy: writing.copy ?? 0 } : card
    })
  )
  if (!copies.length) {
    return
  }
  const host = getStructuredAgentSessionHost()
  if (!host) {
    latest.delete(run.botId)
    return
  }
  const delivery = {
    chat,
    runId: run.id,
    rewrittenAt: rewrite ? runs.get(run.botId)?.revision : undefined
  }
  latest.set(run.botId, delivery)
  const queued = copies.flatMap((card) => {
    const key = deliveryKey(chat, card)
    if (pending.has(key)) {
      return []
    }
    pending.set(key, card)
    return [{ card, key }]
  })
  if (!queued.length) {
    return
  }
  const release = (): void => queued.forEach(({ card, key }) => releasePending(key, card))
  const deliver = async (): Promise<void> => {
    try {
      // Replay can only reuse the journal identity after the reservation is durable.
      await runs.requireSaved(run.botId)
      const current = runs.get(run.botId)
      const append = (card: GoogleSetupCardRef): Promise<boolean> => {
        const id = `${card.runId}:${googleSetupCardKey(card)}:${card.copy ?? 0}`
        return writeInChatThrough(host, chat, googleSetupCardBody(card), 'google-setup:', id)
      }
      const results = await writeReservedSetupCards(current, chat, queued, append, releasePending)
      release()
      const confirmed = results.filter((entry) => entry.written).map((entry) => entry.card)
      const last = latest.get(run.botId)
      if (confirmed.length < results.length && last?.runId === run.id && last.chat === chat) {
        last.rewrittenAt = undefined
      }
      if (!confirmed.length) {
        return
      }
      const before = runs.get(run.botId)?.revision
      runs.rememberCardChats(confirmed, chat)
      // Earlier writes may finish after the latest rewrite was reserved.
      if (last?.runId === run.id && last.rewrittenAt === before) {
        last.rewrittenAt = runs.get(run.botId)?.revision
      }
      await runs.requireSaved(run.botId)
    } catch (error) {
      release()
      // A newer batch in this Home can leave an older reservation needing recovery.
      const last = latest.get(run.botId)
      if (last?.runId === run.id && last.chat === chat) {
        latest.delete(run.botId)
      }
      console.warn('[bots] could not deliver Google setup cards', error)
    }
  }
  runs.trackDelivery(deliver())
}

const needsServices = (run: GoogleSetupRun): boolean =>
  !!run.answers.path && run.answers.path.values[0] !== 'import' && !run.answers.services

// Replay an interrupted write on the first read after restart. A refusal waits for Continue.
export function recoverGoogleSetupCards(
  chat: string | undefined,
  run: GoogleSetupRun | null
): void {
  if (!chat || !run) {
    return
  }
  const missingServices =
    run.state === 'running' &&
    needsServices(run) &&
    run.cardCopies?.services === undefined &&
    !googleSetupWaitingCard(run)
  const interrupted =
    run.cardWrites &&
    latest.get(run.botId)?.runId !== run.id &&
    ((run.state === 'failed' && run.cardWrites.progress) ||
      Object.values(run.cardWrites).some((write) => write.chat === chat))
  if (missingServices || interrupted) {
    try {
      restoreGoogleSetupCard(chat, run)
    } catch (error) {
      console.warn('[bots] could not recover Google setup delivery', error)
    }
  }
}

export function restoreGoogleSetupCard(
  chat: string | undefined,
  run: GoogleSetupRun,
  bringForward = false
): void {
  if (!chat) {
    return
  }
  const ref = { botId: run.botId, runId: run.id }
  if (run.state !== 'running') {
    // A stopped setup still needs Continue if Home moved before the receipt was saved.
    if (run.state === 'failed' && run.cardWrites?.progress) {
      postCards(chat, run, [{ ...ref, card: 'progress' }])
    } else if (run.state === 'done' && run.cardWrites?.connected?.chat === chat) {
      postCards(chat, run, [{ ...ref, card: 'connected' }])
    }
    return
  }
  const waiting: GoogleSetupCardRef = googleSetupWaitingCard(run) ?? {
    ...ref,
    card: needsServices(run) ? 'services' : 'progress'
  }
  const cards = [waiting]
  // Stop lives on the progress card even when a separate step needs an answer.
  if (waiting.card !== 'progress' && run.cardCopies?.progress !== undefined) {
    cards.unshift({ ...ref, card: 'progress' })
  }
  const missing = cards.filter((card) => {
    const key = googleSetupCardKey(card)
    const reserved = run.cardWrites?.[key]
    if (reserved) {
      return reserved.chat !== chat || !pending.has(deliveryKey(chat, card))
    }
    return (bringForward && card === waiting) || run.cardChats?.[key] !== chat
  })
  if (missing.length) {
    postCards(chat, run, missing, true)
  }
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
  restoreGoogleSetupCard(chatSessionId, run, true)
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
    // Repairing an older delivery must not interrupt notification of an already saved answer.
    try {
      restoreGoogleSetupCard(chatSessionId, next)
    } catch (error) {
      console.warn('[bots] could not restore Google setup card', error)
    }
  } else if (chatSessionId) {
    postCards(chatSessionId, next, due)
  }
  return due
}
