import type { DriveCommentWriteView } from '../../shared/google/google-drive-collaboration-types'
import { inlineUntrusted } from '../../shared/quoted-text-fence'

export function formatDriveCommentWrite(view: DriveCommentWriteView): string {
  return `${view.done} on file ${inlineUntrusted(view.fileId)}; comment ${inlineUntrusted(view.commentId)}, reply ${inlineUntrusted(view.replyId)} (${view.account}).`
}
