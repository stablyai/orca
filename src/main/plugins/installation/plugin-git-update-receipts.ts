import { randomUUID } from 'node:crypto'
import type {
  PluginSelfUpdateLastResult,
  PluginSelfUpdateRequest
} from '../../../shared/plugins/workers/plugin-host-api-self-update'
import type { PluginGitUpdateReview } from '../../../shared/plugins/installation/plugin-git-update-review'
import {
  identifyGitUpdate,
  matchesGitUpdateCandidate,
  type Candidate,
  type CandidateIdentity,
  type GitEntry
} from './plugin-git-update-candidate'
import { sameInstall } from './plugin-git-update-source'

const TICKET_TTL_MS = 10 * 60_000

export type GitUpdateTicket = {
  owner: number
  candidateId: string
  expiresAt: number
  previous: GitEntry
  candidate: CandidateIdentity
}
export type HeldGitUpdateReview = { ticket: GitUpdateTicket; payload: PluginGitUpdateReview }

function ticketKey(pluginKey: string, owner: number): string {
  return `${owner}:${pluginKey}`
}

export class PluginGitUpdateTickets {
  private readonly tickets = new Map<string, GitUpdateTicket>()

  get(pluginKey: string, owner: number): GitUpdateTicket | undefined {
    return this.tickets.get(ticketKey(pluginKey, owner))
  }

  issue(previous: GitEntry, owner: number, candidate: Candidate): string {
    const now = Date.now()
    for (const [key, ticket] of this.tickets) {
      if (ticket.expiresAt <= now) {
        this.tickets.delete(key)
      }
    }
    const key = ticketKey(previous.pluginKey, owner)
    const existing = this.tickets.get(key)
    const candidateId =
      existing &&
      sameInstall(existing.previous, previous) &&
      matchesGitUpdateCandidate(existing.candidate, candidate)
        ? existing.candidateId
        : randomUUID()
    this.tickets.set(key, {
      previous,
      owner,
      candidateId,
      expiresAt: now + TICKET_TTL_MS,
      candidate: identifyGitUpdate(candidate)
    })
    return candidateId
  }

  clear(pluginKey: string, owner: number): void {
    this.tickets.delete(ticketKey(pluginKey, owner))
  }

  /** A decision on an older review must not drop a ticket a later check issued. */
  drop(ticket: GitUpdateTicket): void {
    const { previous, owner } = ticket
    if (this.get(previous.pluginKey, owner) === ticket) {
      this.clear(previous.pluginKey, owner)
    }
  }
}

type Receipt = {
  owner: number
  contentHash: string
  expiresAt: number
  status: PluginSelfUpdateLastResult
}
type Decision = PluginSelfUpdateRequest | { status: 'cancelled' }

/** Lets a remounted panel recover the last decision for the same install and window. */
export class PluginGitUpdateReceipts {
  private readonly receipts = new Map<string, Receipt>()

  read(
    pluginKey: string,
    contentHash: string,
    owner: number
  ): PluginSelfUpdateLastResult | undefined {
    const receipt = this.receipts.get(pluginKey)
    return receipt?.owner === owner &&
      receipt.contentHash === contentHash &&
      receipt.expiresAt > Date.now()
      ? receipt.status
      : undefined
  }

  async settle<T extends Decision>(
    ticket: GitUpdateTicket,
    operation: () => Promise<T>
  ): Promise<T> {
    const record = (status: PluginSelfUpdateLastResult): void => {
      this.receipts.set(ticket.previous.pluginKey, {
        owner: ticket.owner,
        contentHash:
          status === 'updated' ? ticket.candidate.contentHash : ticket.previous.contentHash,
        expiresAt: Date.now() + TICKET_TTL_MS,
        status
      })
    }
    try {
      const result = await operation()
      if (result.status !== 'busy' && result.status !== 'review-required') {
        record(result.status)
      }
      return result
    } catch (error) {
      record('failed')
      throw error
    }
  }
}
