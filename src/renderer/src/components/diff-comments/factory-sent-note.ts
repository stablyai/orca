import { useAppStore } from '@/store'
import {
  selectDiffCommentView,
  type DiffCommentOwner
} from '@/store/slices/diff-comments/diff-comment-owner'

type SentNote = { filePath: string; startLine: number; endLine: number; instruction: string }

/** Keeps a sent comment as a note on its lines, where the agent's answer can show up. */
export async function saveFactorySentNote(
  worktreeId: string,
  owner: DiffCommentOwner | null | undefined,
  sent: SentNote,
  factory: { messageId: string; to: string }
): Promise<void> {
  if (!factory.messageId) {
    return
  }
  const sentAt = Date.now()
  const note = {
    worktreeId,
    filePath: sent.filePath,
    source: 'diff' as const,
    startLine: sent.startLine,
    lineNumber: sent.endLine,
    body: sent.instruction,
    side: 'modified' as const,
    sentAt,
    factory: { ...factory, sentAt }
  }
  const { addDiffComment } = useAppStore.getState()
  if (owner && (await addDiffComment(owner, note))) {
    return
  }
  // A queued owner can go stale across a reload; fall back to the copy shown now.
  const current = selectDiffCommentView(useAppStore.getState(), worktreeId, 'selection').owner
  if (current) {
    await addDiffComment(current, note)
  }
}
