import * as z from 'zod'
import { salvagedOptional } from '../../../../src/shared/validation/zod-salvage'
import type { WorktreeDisplayNameSource } from '../row-presentation/worktree-display-name'

// Consumers guard these fields; salvage unreadable records as absent rather than failing unrelated reads.
export const sessionWorktreeRecordSchema = z
  .looseObject({
    worktree: salvagedOptional(
      'worktree',
      z.looseObject({
        worktreeId: salvagedOptional('worktreeId', z.string()),
        id: salvagedOptional('id', z.string()),
        displayName: salvagedOptional('displayName', z.string().nullable()),
        repo: salvagedOptional('repo', z.string().nullable()),
        path: salvagedOptional('path', z.string()),
        hostId: salvagedOptional('hostId', z.string()),
        branch: salvagedOptional('branch', z.string().nullable()),
        head: salvagedOptional('head', z.string()),
        diffComments: z.unknown().optional(),
        mobileDiffReview: z.unknown().optional()
      })
    )
  })
  .transform(
    (
      reply
    ):
      | (WorktreeDisplayNameSource & {
          path?: string
          hostId?: string
          branch?: string | null
          head?: string
          diffComments?: unknown
          mobileDiffReview?: unknown
        })
      | undefined => reply.worktree
  )
