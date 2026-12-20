import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const mcpAppFields = () => ({
  server: z.string().min(1),
  tool: z.string().min(1),
  resourceUri: z.string().min(1),
  prefersBorder: z.boolean().optional()
})

/** Under agent-session-journal-schemas.ts's rules: a tool row's captured app, stored on its host. */
const JournalMcpApp = lazyZodSchema(() =>
  z.object({
    ...mcpAppFields(),
    snapshotPath: z.string().min(1),
    documentPath: z.string().min(1)
  })
)

/** The same app on a tool-call block, named by its journal row. */
const BlockMcpApp = lazyZodSchema(() => z.object({ ...mcpAppFields(), itemId: z.string().min(1) }))

const JournalMcpResourceLinks = lazyZodSchema(() =>
  z.array(z.object({ id: z.uuid(), name: z.string().min(1).max(200) })).max(16)
)

const BlockMcpResourceLinks = lazyZodSchema(() =>
  z.object({ itemId: z.string().min(1), links: JournalMcpResourceLinks })
)

export const journalMcpFields = () => ({
  mcpApp: JournalMcpApp.optional(),
  mcpResourceLinks: JournalMcpResourceLinks.optional()
})

export const blockMcpFields = () => ({
  mcpApp: BlockMcpApp.optional(),
  mcpResourceLinks: BlockMcpResourceLinks.optional()
})
