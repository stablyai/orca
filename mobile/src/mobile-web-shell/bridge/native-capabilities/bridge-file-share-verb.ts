import * as z from 'zod'
import { isChatAttachmentStorePath } from '../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'

// As native.pdf.view, for any file: the shell downloads it and opens the system share sheet. Cancel abandons a download the user walked away from.
// Shells from before the attachment and outside-workspace forms refuse them as bad params.
const fileShareExecutionHost = z.templateLiteral(['runtime:', z.string().min(1)]).optional()
export const fileShareParamsSchema = z.union([
  z.strictObject({
    action: z.literal('open'),
    worktreeId: z.string().min(1),
    relativePath: z.string().min(1),
    executionHost: fileShareExecutionHost
  }),
  // A file outside the workspace, read under the grant the host issued when it resolved the path.
  z.strictObject({
    action: z.literal('open'),
    worktreeId: z.string().min(1),
    absolutePath: z.string().min(1),
    grantId: z.string().min(1),
    executionHost: fileShareExecutionHost
  }),
  z.strictObject({
    action: z.literal('open'),
    attachmentPath: z.string().refine(isChatAttachmentStorePath),
    executionHost: fileShareExecutionHost
  }),
  z.strictObject({ action: z.literal('cancel') })
])
export const fileShareResultSchema = z.strictObject({})

type Open<T> = T extends { action: 'open' } ? Omit<T, 'action'> : never

export type BridgeFileShareParams = Open<z.infer<typeof fileShareParamsSchema>>
