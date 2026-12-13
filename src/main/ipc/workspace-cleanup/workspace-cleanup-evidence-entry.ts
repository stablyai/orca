import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { WorkspaceCleanupGitEvidenceHalves } from './workspace-cleanup-git-evidence'

/** Saved across launches and app updates: bump when a field of the entry changes meaning. */
export const WORKSPACE_CLEANUP_EVIDENCE_VERSION = 2

export type WorkspaceCleanupEvidenceKeys = {
  /** Checkout, HEAD, activity, index and its own remote-tracking refs: what status and ls-files see. */
  local: string
  /** Cached review and coordinator branch name. */
  review: string
  /** Base and coordinator tips: what the merge proof compares HEAD against. */
  drift: string
  /** Every remote ref; they move on every fetch. */
  remotes: string
}

export type WorkspaceCleanupEvidenceEntry = WorkspaceCleanupGitEvidenceHalves & {
  keys: WorkspaceCleanupEvidenceKeys
  landed: boolean
  /** The unpushed answer came from `rev-list --not --remotes`, so any remote ref can change it. */
  readRemotes: boolean
}

export type WorkspaceCleanupEvidenceRow = {
  id: string
  servedAt: number
  entry?: WorkspaceCleanupEvidenceEntry
}

export const WorkspaceCleanupEvidenceRowSchema = lazyZodSchema(
  (): z.ZodType<WorkspaceCleanupEvidenceRow> => {
    const text = z.string().max(8_192)
    const count = z.number().int().nonnegative()
    const review = z.object({ number: count, provider: z.literal('github') })
    return z.object({
      id: text,
      servedAt: z.number().nonnegative(),
      entry: z
        .object({
          keys: z.object({ local: text, review: text, drift: text, remotes: text }),
          landed: z.boolean(),
          readRemotes: z.boolean(),
          local: z.object({
            clean: z.boolean(),
            upstreamAhead: count.nullable(),
            upstreamBehind: count.nullable(),
            checkedAt: z.number(),
            dirtyFileCount: count.nullable(),
            atRiskLocalFiles: z.object({
              count,
              samplePaths: z.array(text).max(16),
              complete: z.boolean()
            }),
            branch: text.optional()
          }),
          refs: z.object({
            merge: z
              .object({
                hostedReview: z
                  .object({
                    provider: z.literal('gitea'),
                    repoId: text,
                    repoPath: text,
                    number: count,
                    url: text,
                    identityUnverified: z.literal(true).optional()
                  })
                  .optional(),
                mergedReview: review
                  .extend({ containsHead: z.boolean(), headOid: text.optional() })
                  .optional(),
                closedReview: review.optional(),
                headInDefaultBranch: z.boolean(),
                aheadOfDefault: count,
                headInCoordinatorBranch: z.boolean().optional()
              })
              .optional(),
            unpushed: z.enum(['unpushed-commits', 'unknown-base']).nullable(),
            headOnRemote: z.boolean().optional()
          })
        })
        .optional()
    })
  }
)
