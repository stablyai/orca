/** The sidecar's schema for a record's park reason and its notice, built inside lazy schemas. */
import { z } from 'zod'
import {
  WSL_MOVE_NOTICE_SKIPPED_MAX,
  WSL_MOVE_NOTICE_SKIPPED_REASONS
} from '#shared/wsl-move/wsl-move-orchestrator-types'

/** Built inside the lazy schemas that use it. */
export const parkReason = () =>
  z.enum([
    'export-incomplete',
    'manifest-too-large',
    'host-update-required',
    'attempts-exhausted',
    'not-now',
    'declined',
    'removal-pending',
    'stuck',
    'finish-pending',
    'path-conflict'
  ])

const skippedSchema = () =>
  z
    .array(
      z.object({
        id: z.string(),
        kind: z.literal('folder').optional(),
        reason: z.enum(WSL_MOVE_NOTICE_SKIPPED_REASONS)
      })
    )
    .max(WSL_MOVE_NOTICE_SKIPPED_MAX)

/** The skipped ids the user last saw listed; one this build can't read reads as none. */
export const wslMoveOrchestratorToldSkippedSchema = () =>
  z
    .object({
      ids: z.array(z.string()).max(WSL_MOVE_NOTICE_SKIPPED_MAX),
      more: z.number().int().positive().optional().catch(undefined)
    })
    .optional()
    .catch(undefined)

export const wslMoveUnlistedWorkspacesSchema = () =>
  z
    .object({
      names: z.array(z.string()).min(1).max(WSL_MOVE_NOTICE_SKIPPED_MAX),
      more: z.number().int().positive().optional().catch(undefined)
    })
    .optional()
    .catch(undefined)

/** A notice this build can't read reads as absent; a skipped list it can't read, as no list. */
export const wslMoveOrchestratorNoticeSchema = () =>
  z
    .discriminatedUnion('kind', [
      z.object({
        kind: z.literal('moved'),
        migrationId: z.string(),
        pending: z.literal(true).optional(),
        later: z.number().int().positive().optional().catch(undefined),
        byUser: z.literal(true).optional().catch(undefined),
        // Lenient: a list this build can't read drops only the list, never the notice.
        skipped: skippedSchema().optional().catch(undefined),
        skippedMore: z.number().int().positive().optional().catch(undefined)
      }),
      z.object({
        kind: z.literal('needs-attention'),
        reason: parkReason()
      }),
      z.object({
        kind: z.literal('left-behind'),
        skipped: skippedSchema().min(1),
        skippedMore: z.number().int().positive().optional().catch(undefined)
      })
    ])
    // A count past a list that didn't read would understate it: without the list, no count.
    .transform((notice) => {
      if (notice.kind !== 'moved' || notice.skipped || notice.skippedMore === undefined) {
        return notice
      }
      const { skippedMore: _past, ...rest } = notice
      return rest
    })
    .optional()
    .catch(undefined)
