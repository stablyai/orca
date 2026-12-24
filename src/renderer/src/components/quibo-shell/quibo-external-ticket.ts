import type { QuiboEngineTicket } from '../../../../shared/quibo/control-room-types'
import type {
  QuiboExternalPhase,
  QuiboExternalPullRequest
} from '../../../../shared/quibo/external-ticket-schema'

export type QuiboExternalWork = { holder: string; phase: QuiboExternalPhase }

/** Who works on the ticket instead of Quibo; null for Quibo's own and for a finished one. */
export const externalWork = ({
  heldBy,
  external,
  status
}: Pick<QuiboEngineTicket, 'heldBy' | 'external' | 'status'>): QuiboExternalWork | null =>
  heldBy && heldBy !== 'finished' && status === 'open'
    ? { holder: heldBy, phase: external?.phase ?? 'unknown' }
    : null

/** The name people know it by. */
export const ticketName = ({
  externalKey,
  cardId
}: Pick<QuiboEngineTicket, 'externalKey' | 'cardId'>): string => externalKey ?? cardId

const live = ({ state }: QuiboExternalPullRequest): boolean => state === 'open' || state === 'draft'

/** Puts what the other tool knows of its pull requests where the engine's own facts would be. */
export function withExternalFacts<T extends QuiboEngineTicket>(ticket: T): T {
  const { heldBy, external } = ticket
  if (!heldBy || !external) {
    return ticket
  }
  const shown = external.pullRequests.findLast(live) ?? external.pullRequests.at(-1)
  return {
    ...ticket,
    pullRequest: shown && { review: shown.review, checks: null },
    facts: {
      branch: null,
      ciUrl: null,
      previewUrl: null,
      ciFirstPassed: null,
      reviewRounds: null,
      mergedAt: null,
      revertedBy: null,
      ...ticket.facts,
      sourceUrl: external.url,
      prNumber: shown?.number ?? null,
      prUrl: shown?.url ?? null,
      prState: shown?.state ?? null,
      ciState: shown?.ci ?? null,
      // Without a known phase nobody has looked, so "no pull request" would be a guess.
      checkedAt: external.phase === 'unknown' ? null : ticket.updatedAt
    }
  }
}
