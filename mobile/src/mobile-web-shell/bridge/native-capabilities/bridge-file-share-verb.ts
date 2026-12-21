import * as z from 'zod'
import { isChatAttachmentStorePath } from '../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'

// As native.pdf.view, for any file: the shell downloads it, then `open` raises the system share sheet and `save` keeps it on the phone.
// Cancel abandons a download the user walked away from.
// Shells from before `save`, or the attachment and outside-workspace forms, refuse them as bad params.
const fileShareAction = z.enum(['open', 'save'])
const fileShareExecutionHost = z.templateLiteral(['runtime:', z.string().min(1)]).optional()
export const fileShareParamsSchema = z.union([
  z.strictObject({
    action: fileShareAction,
    worktreeId: z.string().min(1),
    relativePath: z.string().min(1),
    executionHost: fileShareExecutionHost
  }),
  // A file outside the workspace, read under the grant the host issued when it resolved the path.
  z.strictObject({
    action: fileShareAction,
    worktreeId: z.string().min(1),
    absolutePath: z.string().min(1),
    grantId: z.string().min(1),
    executionHost: fileShareExecutionHost
  }),
  z.strictObject({
    action: fileShareAction,
    attachmentPath: z.string().refine(isChatAttachmentStorePath),
    executionHost: fileShareExecutionHost
  }),
  z.strictObject({ action: z.literal('cancel') })
])
// `saved` answers a save: false where the phone could only offer its share sheet.
export const fileShareResultSchema = z.strictObject({ saved: z.boolean().optional() })

type FileForm<T> = T extends { action: 'cancel' } ? never : Omit<T, 'action'>

export type BridgeFileShareParams = FileForm<z.infer<typeof fileShareParamsSchema>>
