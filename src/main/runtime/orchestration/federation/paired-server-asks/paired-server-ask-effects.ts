// What deciding a paired server's ask leaves to announce: a queued notice wakes the return flush, and
// a card change re-reads the agents' rows. Collected inside the write and published by its outermost
// owner after commit, so a notice is never sent from a write that can still roll back.
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { notifyPeerMailQueued } from '../peer-mail/peer-mail-waiters'
import { notifyPairedServerCardsChanged } from './paired-server-card-notices'

export type PairedAskEffects = {
  noticeQueued: boolean
  /** Every agent's rows, or only these agents'. */
  cards: 'all' | Set<string>
  /** A waiting list changed with no prompt moving. */
  chats: boolean
}

export function noPairedAskEffects(): PairedAskEffects {
  return { noticeQueued: false, cards: new Set(), chats: false }
}

/** Adds `more` into `into`; returns `into`. */
export function mergePairedAskEffects(
  into: PairedAskEffects,
  more: PairedAskEffects
): PairedAskEffects {
  into.noticeQueued ||= more.noticeQueued
  into.chats ||= more.chats
  if (into.cards !== 'all') {
    if (more.cards === 'all') {
      into.cards = 'all'
    } else {
      for (const id of more.cards) {
        into.cards.add(id)
      }
    }
  }
  return into
}

/** Called once per owner, outside any transaction. */
export function publishPairedAskEffects(
  runtime: Pick<OrcaRuntimeService, 'notifyBotsChanged'>,
  db: OrchestrationDb,
  effects: PairedAskEffects
): void {
  if (effects.noticeQueued) {
    notifyPeerMailQueued(db.db)
  }
  if (effects.cards === 'all') {
    notifyPairedServerCardsChanged(runtime)
  } else if (effects.cards.size > 0) {
    notifyPairedServerCardsChanged(runtime, [...effects.cards])
  } else if (effects.chats) {
    runtime.notifyBotsChanged({ kinds: ['chats'] })
  }
}

/** Publishes in a `finally`: a publish failure is logged, and never hides the owner's own error. */
export function publishPairedAskEffectsAfter(
  runtime: Pick<OrcaRuntimeService, 'notifyBotsChanged'>,
  db: OrchestrationDb,
  effects: PairedAskEffects,
  failed: boolean
): void {
  try {
    publishPairedAskEffects(runtime, db, effects)
  } catch (error) {
    if (!failed) {
      throw error
    }
    console.warn('[orchestration] Announcing declined asks failed:', error)
  }
}
