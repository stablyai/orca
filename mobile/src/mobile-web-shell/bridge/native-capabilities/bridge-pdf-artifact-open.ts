import * as z from 'zod'
import { mobileFileMediaMime, PDF_MIME_TYPE } from '../../../files/media/mobile-file-media'

export const pdfArtifactOpenSchema = z.strictObject({
  action: z.literal('open'),
  artifact: z.strictObject({
    source: z.literal('terminalArtifact'),
    worktreeId: z.string().min(1),
    absolutePath: z.string().refine((path) => mobileFileMediaMime(path) === PDF_MIME_TYPE),
    grantId: z.string().min(1),
    terminalHandle: z.string().optional(),
    pathText: z.string().optional(),
    cwd: z.string().optional(),
    nativeChatContext: z.strictObject({ tabId: z.string(), sessionId: z.string() }).optional(),
    readOnly: z.literal(true).optional()
  }),
  executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
})
