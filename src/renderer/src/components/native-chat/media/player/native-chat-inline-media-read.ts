import { readRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import {
  getRelativePathInsideWorktree,
  hasRemoteRuntimeOwner,
  localAccess
} from '@/runtime/files/runtime-file-routing'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { chatMediaAccess } from '@/lib/files/access/local-file-access'
import { MEDIA_PREVIEW_MAX_BYTES } from '../../../../../../shared/file-preview/media-mime-types'

export type NativeChatInlineMediaRead =
  | { status: 'ready'; src: string }
  | { status: 'missing' | 'too-large' | 'failed' }

const MEDIA_ACCESS = chatMediaAccess()
const MISSING_FILE = /\bENOENT\b|no such file|not found on its host/i

/** A playable URL for a file a reply names, read on the chat's own host. */
export async function readNativeChatInlineMedia(
  context: RuntimeFileOperationArgs,
  filePath: string
): Promise<NativeChatInlineMediaRead> {
  try {
    const remote = hasRemoteRuntimeOwner(context)
    if (!remote) {
      if (context.target.kind === 'environment') {
        return { status: 'failed' }
      }
      // A local preview URL is minted unread, so the file is checked first.
      const stat = await window.api.fs.stat({
        filePath,
        connectionId: context.connectionId,
        ...localAccess(context.connectionId, MEDIA_ACCESS)
      })
      if (stat.isDirectory) {
        return { status: 'failed' }
      }
      if (stat.size > MEDIA_PREVIEW_MAX_BYTES) {
        return { status: 'too-large' }
      }
    }
    const content = await readRuntimeFileContent({
      target: context.target,
      filePath,
      // Outside the workspace, a host file is named by its own path and read through a grant.
      relativePath: getRelativePathInsideWorktree(context.worktreePath, filePath) ?? filePath,
      worktreeId: context.worktreeId ?? undefined,
      connectionId: context.connectionId,
      expectedExternalSshTargetId: context.expectedExternalSshTargetId,
      expectedEnvironmentPairingRevision: context.expectedEnvironmentPairingRevision,
      access: MEDIA_ACCESS,
      pageOversizedBinary: true
    })
    if (content.size !== undefined && content.size > MEDIA_PREVIEW_MAX_BYTES) {
      return { status: 'too-large' }
    }
    return content.mediaUrl ? { status: 'ready', src: content.mediaUrl } : { status: 'failed' }
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    return { status: MISSING_FILE.test(message) ? 'missing' : 'failed' }
  }
}
