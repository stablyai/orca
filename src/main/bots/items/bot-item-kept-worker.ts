// How a linked worker last ended, as its item keeps it. Its SQL (bot-item-worker-runs.ts) runs only in
// the bots DB worker, so main-thread readers import from here.
import type { BotItemLinkView, BotItemWorkerState } from '#shared/bots/items/bot-items'

export const ENDED_STATES = [
  'completed',
  'failed',
  'stopped'
] as const satisfies BotItemWorkerState[]
type EndedState = (typeof ENDED_STATES)[number]

export type BotItemWorkerRun = {
  /** The linked Dispatch, as the item's link names it. */
  ref: string
  /** The chain's newest Dispatch, whose end this is. */
  dispatchId: string
  state: EndedState
  title: string | null
  agent: string | null
  host: string | null
  hostEnvironmentId: string | null
  startedAt: number
  /** Null when its end was never recorded, so it has no honest duration. */
  settledAt: number | null
  /** How long the chain's runs before this one took, from the linked Dispatch on. */
  earlierRunsMs: number
  reportSubject: string | null
  reason: string | null
}

/** How long a worker's runs before `dispatchId` took, as its kept end says. */
export function msBeforeRun(kept: BotItemWorkerRun | undefined, dispatchId: string): number {
  if (!kept) {
    return 0
  }
  return kept.dispatchId === dispatchId || kept.settledAt === null
    ? kept.earlierRunsMs
    : kept.earlierRunsMs + Math.max(0, kept.settledAt - kept.startedAt)
}

/** A worker whose own record is gone, as its kept end says. */
export function keptWorkerLink(
  ref: string,
  kept: BotItemWorkerRun
): Extract<BotItemLinkView, { kind: 'dispatch' }> {
  return {
    kind: 'dispatch',
    ref,
    latest: kept.dispatchId === ref ? null : kept.dispatchId,
    title: kept.title,
    state: kept.state,
    ...(kept.agent ? { agent: kept.agent } : {}),
    host: kept.host,
    ...(kept.hostEnvironmentId ? { hostEnvironmentId: kept.hostEnvironmentId } : {}),
    startedAt: kept.startedAt,
    settledAt: kept.settledAt,
    ...(kept.earlierRunsMs > 0 ? { earlierRunsMs: kept.earlierRunsMs } : {}),
    report: kept.reportSubject === null ? null : { subject: kept.reportSubject, body: null },
    reason: kept.reason,
    pr: null
  }
}
