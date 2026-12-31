import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Under agent-session-journal-schemas.ts's rules: what a tool call's block and row both carry. */
export const toolMetadataFields = () => ({
  taskInputShortened: z.literal(true).optional(),
  mcpIdentity: z
    .object({
      server: z.string(),
      tool: z.string(),
      plugin: z.object({ key: z.string(), server: z.string() }).optional()
    })
    .optional(),
  exitCode: z.number().int().optional(),
  durationMs: z.number().nonnegative().optional(),
  webSearchResults: z.array(z.object({ title: z.string(), url: z.string() })).optional(),
  outputImagePaths: z.array(z.string()).optional(),
  readImagePaths: z.array(z.string()).optional()
})

export const EditPatch = lazyZodSchema(() =>
  z.object({
    filePath: z.string().optional(),
    hunks: z.array(
      z.object({
        oldStart: z.number(),
        oldLines: z.number(),
        newStart: z.number(),
        newLines: z.number(),
        lines: z.array(z.string())
      })
    ),
    cut: z.object({ added: z.number(), removed: z.number() }).optional()
  })
)
