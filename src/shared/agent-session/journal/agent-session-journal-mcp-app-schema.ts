import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const mcpAppFields = () => ({
  server: z.string().min(1),
  tool: z.string().min(1),
  resourceUri: z.string().min(1),
  viewId: z.string().optional(),
  cancelled: z.boolean().optional(),
  previewState: z.enum(['running', 'unavailable']).optional(),
  revision: z.string().optional(),
  prefersBorder: z.boolean().optional()
})

/** Under agent-session-journal-schemas.ts's rules: a tool row's captured app, stored on its host. */
export const JournalMcpApp = lazyZodSchema(() =>
  z.object({
    ...mcpAppFields(),
    snapshotPath: z.string().min(1),
    documentPath: z.string().min(1)
  })
)

/** The same app on a tool-call block, named by its journal row. */
export const BlockMcpApp = lazyZodSchema(() =>
  z.object({
    ...mcpAppFields(),
    itemId: z.string().min(1),
    legacyRow: z.string().min(1).max(64).optional()
  })
)
