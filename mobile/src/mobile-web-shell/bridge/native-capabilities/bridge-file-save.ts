import * as z from 'zod'
import { isPosixAbsolutePath } from '../../../../../src/shared/file-access/cross-platform-path'
import { isChatAttachmentStorePath } from '../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { splitWorktreeIdForFilesystem } from '../../../../../src/shared/worktree/id'
import { isSafeBridgeRelativePath } from './bridge-video-save-verb'

export function isPosixFileSaveWorktree(worktreeId: string): boolean {
  const worktreePath = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  return worktreePath !== undefined && isPosixAbsolutePath(worktreePath)
}

const fileSaveAction = z.enum(['open', 'stat'])
const fileSaveExecutionHost = z.templateLiteral(['runtime:', z.string().min(1)]).optional()
export const fileSaveCancelParamsSchema = z.strictObject({ action: z.literal('cancel') })

export const fileSaveParamsSchema = z.union([
  z
    .strictObject({
      action: fileSaveAction,
      worktreeId: z.string().min(1),
      relativePath: z.string(),
      executionHost: fileSaveExecutionHost
    })
    .refine(({ worktreeId, relativePath }) =>
      isPosixFileSaveWorktree(worktreeId)
        ? !relativePath.includes('\0') &&
          relativePath.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
        : isSafeBridgeRelativePath(relativePath)
    ),
  z.strictObject({
    action: fileSaveAction,
    worktreeId: z.string().min(1),
    absolutePath: z.string().min(1),
    grantId: z.string().min(1),
    terminalHandle: z.string().min(1).optional(),
    pathText: z.string().min(1).optional(),
    cwd: z.string().min(1).optional(),
    nativeChatContext: z
      .strictObject({ tabId: z.string().min(1), sessionId: z.string().min(1) })
      .optional(),
    executionHost: fileSaveExecutionHost
  }),
  z.strictObject({
    action: fileSaveAction,
    attachmentPath: z.string().refine(isChatAttachmentStorePath),
    executionHost: fileSaveExecutionHost
  }),
  fileSaveCancelParamsSchema
])
type SaveRequest = Exclude<z.infer<typeof fileSaveParamsSchema>, { action: 'cancel' }>
type SaveTarget<T> = T extends SaveRequest ? Omit<T, 'action'> : never
export type BridgeFileSaveTarget = SaveTarget<SaveRequest>
export const fileSaveResultSchema = z.strictObject({
  saved: z.boolean().optional(),
  size: z.number().int().nonnegative().optional()
})
