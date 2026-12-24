import * as z from 'zod'
import { CodemodeMetadataSchema } from './agent-session-journal-codemode-schema'

/** Under agent-session-journal-schemas.ts's rules: what a tool call's block and row both carry. */
export const toolMetadataFields = () => ({
  mcpIdentity: z.object({ server: z.string(), tool: z.string() }).optional(),
  codemode: CodemodeMetadataSchema.optional(),
  exitCode: z.number().int().optional(),
  durationMs: z.number().nonnegative().optional(),
  webSearchResults: z.array(z.object({ title: z.string(), url: z.string() })).optional(),
  outputImagePaths: z.array(z.string()).optional(),
  readImagePaths: z.array(z.string()).optional()
})
