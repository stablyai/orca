import * as z from 'zod'
import { normalizedExecutionHostIdSchema } from '#shared/execution-host/execution-host-id-schema'
import { salvagingArray } from '#shared/validation/zod-salvage'

// Preserve null for unreadable canonical command lists so load/save cannot erase host commands with an invented empty list.
export const terminalQuickCommandsSchema = z
  .looseObject({ terminalQuickCommands: z.unknown().optional() })
  .nullish()
  .transform((reply) => reply?.terminalQuickCommands)

// Project scope reads only host/project/repo membership; unreadable rows drop individually.
export const quickCommandProjectSetupsSchema = z.looseObject({
  setups: salvagingArray(
    z.object({ hostId: normalizedExecutionHostIdSchema, projectId: z.string(), repoId: z.string() })
  )
})
