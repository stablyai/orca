import type {
  PluginSelfUpdateLastResult,
  PluginSelfUpdateRequest
} from '../../../shared/plugins/workers/plugin-host-api-self-update'
import type { PluginGitUpdateReview } from '../../../shared/plugins/installation/plugin-git-update-review'
import type { CandidateIdentity, GitEntry } from './plugin-git-update-candidate'

export type GitUpdateTicket = {
  owner: number
  candidateId: string
  expiresAt: number
  previous: GitEntry
  candidate: CandidateIdentity
}
export type HeldGitUpdateReview = { ticket: GitUpdateTicket; payload: PluginGitUpdateReview }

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
        expiresAt: Date.now() + 10 * 60_000,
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
