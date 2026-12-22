import { googleSetupCardKey, type GoogleSetupCardRef } from '../../shared/google/google-setup-card'
import type { GoogleSetupRun } from '../../shared/google/google-setup-run'

// Persist the journal identity first. After a crash the same append can safely finish the delivery.
export function reserveGoogleSetupCards(
  run: GoogleSetupRun,
  chat: string,
  refs: GoogleSetupCardRef[]
): { next: GoogleSetupRun; cards: GoogleSetupCardRef[] } {
  const revision = run.revision + 1
  const cardCopies = { ...run.cardCopies }
  const cardWrites = { ...run.cardWrites }
  const cards = refs.map((ref) => {
    const key = googleSetupCardKey(ref)
    const pending = cardWrites[key]
    const copy =
      pending?.chat === chat ? pending.copy : (ref.copy ?? (key in cardCopies ? revision : 0))
    cardWrites[key] = { chat, copy }
    cardCopies[key] ??= 0
    return copy ? { ...ref, copy } : ref
  })
  return { next: { ...run, revision, cardCopies, cardWrites }, cards }
}

export function confirmGoogleSetupCard(
  run: GoogleSetupRun,
  chat: string,
  ref: GoogleSetupCardRef
): GoogleSetupRun | null {
  const key = googleSetupCardKey(ref)
  const copy = ref.copy ?? 0
  const pending = run.cardWrites?.[key]
  if (pending?.chat !== chat || pending.copy !== copy) {
    return null
  }
  const cardWrites = { ...run.cardWrites }
  delete cardWrites[key]
  return {
    ...run,
    cardWrites,
    cardCopies: { ...run.cardCopies, [key]: copy },
    cardChats: { ...run.cardChats, [key]: chat },
    revision: run.revision + (copy ? 1 : 0)
  }
}
