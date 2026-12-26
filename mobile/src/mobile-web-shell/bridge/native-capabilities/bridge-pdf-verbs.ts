import * as z from 'zod'
import { isChatAttachmentStorePath } from '../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { mobileFileMediaMime, PDF_MIME_TYPE } from '../../../files/media/mobile-file-media'

// The shell downloads the file itself; page bytes would need staging verbs and exceed the frame cap.
// Bridge requests cannot be cancelled, so a preview the user left sends cancel; one verb keeps routes within the grant ceiling.
// A chat attachment names its file in the host's attachment store instead of a workspace.
export function chatAttachmentOpenSchema(isType: (path: string) => boolean) {
  return z.strictObject({
    action: z.literal('open'),
    attachmentPath: z.string().refine((path) => isChatAttachmentStorePath(path) && isType(path)),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  })
}

export const pdfViewParamsSchema = z.union([
  z.strictObject({
    action: z.literal('open'),
    worktreeId: z.string().min(1),
    relativePath: z.string().refine((path) => mobileFileMediaMime(path) === PDF_MIME_TYPE),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  }),
  chatAttachmentOpenSchema((path) => mobileFileMediaMime(path) === PDF_MIME_TYPE),
  z.strictObject({ action: z.literal('cancel') })
])
export const pdfViewResultSchema = z.strictObject({})

// Distributes over the workspace and chat-attachment forms of an open.
export type BridgeOpenParams<T> = T extends { action: 'open' } ? Omit<T, 'action'> : never

export type BridgePdfOpenParams = BridgeOpenParams<z.infer<typeof pdfViewParamsSchema>>

// The shell downloads and draws the first page itself; one small JPEG fits a single reply.
export const PDF_THUMBNAIL_MAX_BASE64_CHARS = 256 * 1024

export const pdfThumbnailParamsSchema = z.strictObject({
  worktreeId: z.string().min(1),
  relativePath: z.string().refine((path) => mobileFileMediaMime(path) === PDF_MIME_TYPE),
  executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
})

export const pdfThumbnailResultSchema = z.strictObject({
  jpegBase64: z
    .string()
    .min(1)
    .max(PDF_THUMBNAIL_MAX_BASE64_CHARS)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/)
})

export type BridgePdfThumbnailParams = z.infer<typeof pdfThumbnailParamsSchema>

export const PDF_THUMBNAIL_VERB = {
  params: pdfThumbnailParamsSchema,
  result: pdfThumbnailResultSchema,
  desktop: true
} as const
