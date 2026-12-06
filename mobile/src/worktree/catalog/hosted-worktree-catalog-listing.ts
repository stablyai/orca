import * as z from 'zod'
import {
  WORKTREE_COVERAGE_MAX_BYTES,
  WORKTREE_COVERAGE_MAX_KEY_BYTES,
  worktreeCatalogCoverageSchema,
  type WorktreeCatalogCoverage
} from '../../../../src/shared/worktree/catalog/worktree-catalog-coverage'
import { utf8ByteLength } from '../../mobile-web-shell/bridge/protocol/bridge-caps'

export const listingHostScopeSchema = z.strictObject({
  hostIds: z.array(z.string()),
  omittedHostIds: z.array(z.string())
})

export type HostedWorktreeListing = {
  mode: 'paged' | 'legacy'
  enumerated: number
  totalCount: number
  truncated: boolean
  hostScope?: z.output<typeof listingHostScopeSchema>
  coverage?: WorktreeCatalogCoverage
}

export const hostedWorktreeCoverageSchema = worktreeCatalogCoverageSchema.refine((coverage) => {
  const keys = [
    ...coverage.current,
    ...coverage.lastStored,
    ...coverage.unknown.map(([key]) => key)
  ]
  return (
    new Set(keys).size === keys.length &&
    new Set(coverage.registrations.map(([key]) => key)).size === coverage.registrations.length &&
    coverage.registrations.every((entry) =>
      entry.every(
        (field) => field === null || utf8ByteLength(field) <= WORKTREE_COVERAGE_MAX_KEY_BYTES
      )
    ) &&
    keys.every((key) => utf8ByteLength(key) <= WORKTREE_COVERAGE_MAX_KEY_BYTES) &&
    utf8ByteLength(JSON.stringify(coverage)) <= WORKTREE_COVERAGE_MAX_BYTES
  )
})

const legacyListingSchema = z.object({
  totalCount: z.number().int().nonnegative().optional().catch(undefined),
  truncated: z.boolean().optional().catch(undefined),
  hostScope: listingHostScopeSchema.optional().catch(undefined)
})

export function legacyWorktreeListing(result: unknown, enumerated: number): HostedWorktreeListing {
  const parsed = legacyListingSchema.safeParse(result)
  const listing = parsed.success ? parsed.data : undefined
  const totalCount = Math.max(enumerated, listing?.totalCount ?? enumerated)
  return {
    mode: 'legacy',
    enumerated,
    totalCount,
    truncated:
      listing?.truncated === true ||
      (listing?.totalCount !== undefined && listing.totalCount !== enumerated),
    hostScope: listing?.hostScope
  }
}

/** The legacy scope lists rowless hosts as omitted, even for a complete reply. */
export function legacyListingOmissions(listing: HostedWorktreeListing): readonly string[] {
  return (
    (listing.truncated &&
      listing.hostScope?.omittedHostIds.filter(
        (hostId) => hostId === 'local' || hostId.startsWith('ssh:')
      )) ||
    []
  )
}
