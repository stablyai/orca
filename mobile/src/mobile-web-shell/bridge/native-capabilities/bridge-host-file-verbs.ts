import * as z from 'zod'
import {
  isChatAttachmentStorePath,
  isChatZipAttachmentPath
} from '../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import {
  isOfficeDocumentMime,
  mobileFileMediaMime,
  PDF_MIME_TYPE
} from '../../../files/media/mobile-file-media'

// The shell downloads the file itself; page bytes would need staging verbs and exceed the frame cap.
// Bridge requests cannot be cancelled, so a preview the user left sends cancel; one verb keeps routes within the grant ceiling.
// A chat attachment names its file in the host's attachment store instead of a workspace.
function chatAttachmentOpenSchema(isType: (path: string) => boolean) {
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
type OpenParams<T> = T extends { action: 'open' } ? Omit<T, 'action'> : never

export type BridgePdfOpenParams = OpenParams<z.infer<typeof pdfViewParamsSchema>>

function isSafeBridgeRelativePath(relativePath: string): boolean {
  if (
    !relativePath ||
    relativePath.includes('\0') ||
    relativePath.startsWith('/') ||
    /^[a-zA-Z]:[\\/]/.test(relativePath)
  ) {
    return false
  }
  return relativePath
    .replace(/\\/g, '/')
    .split('/')
    .every((part) => part !== '' && part !== '.' && part !== '..')
}

// As native.pdf.view, for Office files. A separate verb, so a shell that only opens PDFs never advertises it and the page asks for an update.
export const documentViewParamsSchema = z.union([
  z.strictObject({
    action: z.literal('open'),
    worktreeId: z.string().min(1),
    relativePath: z
      .string()
      .refine(
        (path) =>
          isSafeBridgeRelativePath(path) && isOfficeDocumentMime(mobileFileMediaMime(path) ?? '')
      ),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  }),
  chatAttachmentOpenSchema((path) => isOfficeDocumentMime(mobileFileMediaMime(path) ?? '')),
  z.strictObject({ action: z.literal('cancel') })
])
export const documentViewResultSchema = z.strictObject({})

export type BridgeDocumentOpenParams = OpenParams<z.infer<typeof documentViewParamsSchema>>

// As native.pdf.view, for any file: the shell downloads it and opens the system share sheet. Cancel abandons a download the user walked away from.
export const fileShareParamsSchema = z.union([
  z.strictObject({
    action: z.literal('open'),
    worktreeId: z.string().min(1),
    relativePath: z.string().min(1),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  }),
  chatAttachmentOpenSchema(isChatZipAttachmentPath),
  z.strictObject({ action: z.literal('cancel') })
])
export const fileShareResultSchema = z.strictObject({})

export type BridgeFileShareParams = OpenParams<z.infer<typeof fileShareParamsSchema>>
