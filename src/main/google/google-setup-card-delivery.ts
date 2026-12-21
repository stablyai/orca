import {
  googleSetupCardBody,
  googleSetupCardKey,
  type GoogleSetupCardRef
} from '../../shared/google/google-setup-card'
import type { GoogleSetupRun } from '../../shared/google/google-setup-run'
import { writeInChatThrough, type ChatStatusLineHost } from '../bots/bot-chat-status-line'

// Persist the journal identity first. After a crash the same append can safely finish the delivery.
export function reserveGoogleSetupCards(
  run: GoogleSetupRun,
  chat: string,
  refs: GoogleSetupCardRef[]
): { next: GoogleSetupRun; cards: GoogleSetupCardRef[]; changed: boolean } {
  const revision = run.revision + 1
  const cardCopies = { ...run.cardCopies }
  const cardWrites = { ...run.cardWrites }
  let changed = false
  const cards = refs.map((ref) => {
    const key = googleSetupCardKey(ref)
    const pending = cardWrites[key]
    const copy =
      pending?.chat === chat ? pending.copy : (ref.copy ?? (key in cardCopies ? revision : 0))
    if (pending?.chat !== chat || pending.copy !== copy) {
      cardWrites[key] = { chat, copy }
      changed = true
    }
    if (!(key in cardCopies)) {
      cardCopies[key] = 0
      changed = true
    }
    return copy ? { ...ref, copy } : ref
  })
  return {
    next: changed ? { ...run, revision, cardCopies, cardWrites } : run,
    cards,
    changed
  }
}

export function confirmGoogleSetupCards(
  run: GoogleSetupRun,
  chat: string,
  refs: readonly GoogleSetupCardRef[]
): { next: GoogleSetupRun; replaced: boolean } | null {
  let changed = false
  let replaced = false
  const cardWrites = { ...run.cardWrites }
  const cardCopies = { ...run.cardCopies }
  const cardChats = { ...run.cardChats }
  for (const ref of refs) {
    const key = googleSetupCardKey(ref)
    const copy = ref.copy ?? 0
    const pending = cardWrites[key]
    if (pending?.chat !== chat || pending.copy !== copy) {
      continue
    }
    delete cardWrites[key]
    cardCopies[key] = copy
    cardChats[key] = chat
    changed = true
    if (copy > 0) {
      replaced = true
    }
  }
  if (!changed) {
    return null
  }
  return {
    next: {
      ...run,
      cardWrites,
      cardCopies,
      cardChats,
      revision: run.revision + (replaced ? 1 : 0)
    },
    replaced
  }
}

export function isCardReservationCurrent(
  run: GoogleSetupRun | null,
  chat: string,
  card: GoogleSetupCardRef
): boolean {
  const write = run?.id === card.runId ? run.cardWrites?.[googleSetupCardKey(card)] : undefined
  return write?.chat === chat && write.copy === (card.copy ?? 0)
}

export function writeReservedSetupCards(
  host: ChatStatusLineHost,
  run: GoogleSetupRun | null,
  chat: string,
  queued: readonly { card: GoogleSetupCardRef; key: string }[],
  release: (key: string, card: GoogleSetupCardRef) => void
): Promise<{ card: GoogleSetupCardRef; key: string; written: boolean }[]> {
  const active = queued.filter(({ card, key }) => {
    const stillCurrent = isCardReservationCurrent(run, chat, card)
    if (!stillCurrent) {
      release(key, card)
    }
    return stillCurrent
  })
  return Promise.all(
    active.map(async ({ card, key }) => {
      const id = `${card.runId}:${googleSetupCardKey(card)}:${card.copy ?? 0}`
      const written = await writeInChatThrough(
        host,
        chat,
        googleSetupCardBody(card),
        'google-setup:',
        id
      )
      if (!written) {
        release(key, card)
      }
      return { card, key, written }
    })
  )
}
