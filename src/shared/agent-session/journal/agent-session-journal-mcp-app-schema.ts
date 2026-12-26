import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const mcpAppFields = () => ({
  server: z.string().min(1),
  tool: z.string().min(1),
  resourceUri: z.string().min(1),
  prefersBorder: z.boolean().optional()
})

/** Under agent-session-journal-schemas.ts's rules: a tool row's captured app, stored on its host. */
export const JournalMcpApp = lazyZodSchema(() =>
  z.object({
    ...mcpAppFields(),
    hasAppData: z.boolean().optional(),
    snapshotPath: z.string().min(1),
    documentPath: z.string().min(1)
  })
)

/** The same app on a tool-call block, named by its journal row. */
export const BlockMcpApp = lazyZodSchema(() =>
  z.object({ ...mcpAppFields(), itemId: z.string().min(1), version: z.string().optional() })
)
