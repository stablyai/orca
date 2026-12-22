// Types for reading a bot's live work for a turn.
import type { BotAgent } from '../../shared/bot-types'
import type { BotItem } from '../../shared/bots/bot-items'
import type { BotWorkerSummary } from '../../shared/bots/bot-work-list'
import type { botActiveWorkSection } from './bot-active-work'
import type { BotItemRecord } from './bot-items-schema'

export type BotActiveWorkListed = Pick<BotItemRecord, 'number' | 'lastActivityAt'> &
  Partial<Pick<BotItemRecord, 'snoozedUntil'>>

export type BotActiveWorkItemOptions = {
  order?: 'desc' | 'asc'
  activeAtMost?: number
  skipCounts?: boolean
}

type Shown = Parameters<typeof botActiveWorkSection>[0][number]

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
  /** The agent of the turn the section is for, which quotes its titles its own way. */
  agent?: BotAgent
  /** The session's Orca CLI command; the shared default when absent. */
  cliCommand?: string
}
