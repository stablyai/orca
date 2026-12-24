import * as z from 'zod'

/** Under agent-session-journal-schemas.ts's rules: what a tool call's block and row both carry. */
export const toolMetadataFields = () => ({
  mcpIdentity: z.object({ server: z.string(), tool: z.string() }).optional(),
  exitCode: z.number().int().optional(),
  durationMs: z.number().nonnegative().optional(),
  observedTiming: z
    .object({
      startedAt: z.number().nonnegative(),
      completedAt: z.number().nonnegative().optional()
    })
    .optional(),
  webSearchResults: z.array(z.object({ title: z.string(), url: z.string() })).optional(),
  outputImagePaths: z.array(z.string()).optional(),
  readImagePaths: z.array(z.string()).optional()
})
