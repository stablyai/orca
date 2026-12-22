// What the live-work reader reads through, so tests and benchmarks can stand in for the runtime.
import type { BotItem } from '../../shared/bots/bot-items'
import type { BotAgent } from '../../shared/bot-types'
import type { BotWorkerSummary } from '../../shared/bots/bot-work-list'
import type { botActiveWorkSection } from './bot-active-work'
import type { BotItemRecord } from './bot-items-schema'

export type BotActiveWorkListed = Pick<BotItemRecord, 'number' | 'lastActivityAt'> &
  Partial<Pick<BotItemRecord, 'snoozedUntil'>>
/** The turn the section is for: its agent quotes titles its own way, and is given its own CLI name. */
export type BotActiveWorkTurn = { agent?: BotAgent; cliCommand?: string }
type Shown = Parameters<typeof botActiveWorkSection>[0][number]

export type BotActiveWorkItemOptions = {
  order?: 'desc' | 'asc'
  activeAtMost?: number
  skipCounts?: boolean
}

export type BotActiveWorkReads<R extends BotActiveWorkListed = BotItemRecord> = {
  items: (
    status: 'needs_you' | 'working' | 'waiting' | 'planned',
    limit: number,
    cursor?: { at: number; number: number },
    options?: BotActiveWorkItemOptions
  ) => Promise<{ items: R[]; counts: Partial<Record<BotItem['status'], number>> }>
  views: (items: readonly R[]) => Promise<Shown[]>
  workers: () => Promise<BotWorkerSummary[]>
  staleDays?: number | null
  turn?: BotActiveWorkTurn
  /** The reads hold only one chat's items. */
  ownChat?: boolean
}
