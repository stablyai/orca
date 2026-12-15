import * as z from 'zod'
import { relativePathInsideRoot } from '../../../../src/shared/file-access/cross-platform-path'
import type { MobileFileTabDocRpcSender } from './mobile-file-tab-doc-operations'

const fileScope = z.object({
  mobileFileRoot: z.string().optional(),
  worktree: z.object({ path: z.string() })
})

// Git addresses checkout paths. Only the host knows whether this socket reads files relative to the task.
export async function mobileTaskFilePath(
  client: MobileFileTabDocRpcSender,
  worktreeId: string,
  relativePath: string,
  absolutePath?: string
): Promise<string> {
  const info = await client.sendRequest('worktree.show', { worktree: `id:${worktreeId}` })
  if (!info.ok) {
    throw new Error(info.error.message)
  }
  const { mobileFileRoot, worktree } = fileScope.parse(info.result)
  if (!mobileFileRoot) {
    return relativePath
  }
  if (absolutePath) {
    return relativePathInsideRoot(mobileFileRoot, absolutePath) ?? relativePath
  }
  const prefix = relativePathInsideRoot(mobileFileRoot, worktree.path)
  return prefix ? `${prefix}/${relativePath}` : relativePath
}
