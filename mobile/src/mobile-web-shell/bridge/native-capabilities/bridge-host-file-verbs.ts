import * as z from 'zod'
import { isChatAttachmentStorePath } from '../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import {
  isPosixAbsolutePath,
  isWindowsAbsolutePathLike
} from '../../../../../src/shared/file-access/cross-platform-path'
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

// A file outside the workspace that the host granted a chat or terminal link to; the rest re-resolves an expired grant.
// Shells from before this shape refuse it as native_verb_params, which the page reads as "update the app".
function terminalArtifactOpenSchema(isType: (path: string) => boolean) {
  return z.strictObject({
    action: z.literal('open'),
    terminalArtifact: z.strictObject({
      worktreeId: z.string().min(1),
      absolutePath: z
        .string()
        .refine(
          (path) =>
            !path.includes('\0') &&
            (isPosixAbsolutePath(path) || isWindowsAbsolutePathLike(path)) &&
            isType(path)
        ),
      grantId: z.string().min(1),
      terminalHandle: z.string().min(1).optional(),
      pathText: z.string().min(1).optional(),
      cwd: z.string().min(1).optional(),
      nativeChatContext: z
        .strictObject({ tabId: z.string().min(1), sessionId: z.string().min(1) })
        .optional()
    }),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  })
}

const isPdfPath = (path: string) => mobileFileMediaMime(path) === PDF_MIME_TYPE

export const pdfViewParamsSchema = z.union([
  z.strictObject({
    action: z.literal('open'),
    worktreeId: z.string().min(1),
    relativePath: z.string().refine(isPdfPath),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  }),
  chatAttachmentOpenSchema(isPdfPath),
  terminalArtifactOpenSchema(isPdfPath),
  z.strictObject({ action: z.literal('cancel') })
])
export const pdfViewResultSchema = z.strictObject({})

// Distributes over the workspace, chat-attachment and outside-the-workspace forms of an open.
type OpenParams<T> = T extends { action: 'open' } ? Omit<T, 'action'> : never

export type BridgePdfOpenParams = OpenParams<z.infer<typeof pdfViewParamsSchema>>

export type BridgeTerminalArtifactFile = Extract<
  BridgePdfOpenParams,
  { terminalArtifact: unknown }
>['terminalArtifact']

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
const isOfficePath = (path: string) => isOfficeDocumentMime(mobileFileMediaMime(path) ?? '')

export const documentViewParamsSchema = z.union([
  z.strictObject({
    action: z.literal('open'),
    worktreeId: z.string().min(1),
    relativePath: z.string().refine((path) => isSafeBridgeRelativePath(path) && isOfficePath(path)),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  }),
  chatAttachmentOpenSchema(isOfficePath),
  terminalArtifactOpenSchema(isOfficePath),
  z.strictObject({ action: z.literal('cancel') })
])
export const documentViewResultSchema = z.strictObject({})

export type BridgeDocumentOpenParams = OpenParams<z.infer<typeof documentViewParamsSchema>>

// As native.pdf.view, for any file: the shell downloads it and opens the system share sheet. Cancel abandons a download the user walked away from.
export const fileShareParamsSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('open'),
    worktreeId: z.string().min(1),
    relativePath: z.string().min(1),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  }),
  z.strictObject({ action: z.literal('cancel') })
])
export const fileShareResultSchema = z.strictObject({})

export type BridgeFileShareParams = Omit<
  Extract<z.infer<typeof fileShareParamsSchema>, { action: 'open' }>,
  'action'
>
