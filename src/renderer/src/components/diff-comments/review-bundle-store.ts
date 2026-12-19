import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import type { DiffCommentOwner } from '@/store/slices/diff-comments/diff-comment-owner'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'

export type ReviewBundleComment = {
  id: string
  filePath: string
  startLine: number
  endLine: number
  hunk: { firstLine: number; lines: string[] }
  instruction: string
  owner?: DiffCommentOwner
}

export type ReviewBundle = { to: string; ticketId: string; comments: ReviewBundleComment[] }

type ReviewBundleState = {
  bundles: Record<string, ReviewBundle>
  sending: Record<string, boolean>
  add: (
    worktreeId: string,
    target: { name: string; ticketId: string },
    comment: Omit<ReviewBundleComment, 'id'>
  ) => void
  remove: (worktreeId: string, ids: string[]) => void
  setSending: (worktreeId: string, sending: boolean) => void
}

export const useReviewBundleStore = create<ReviewBundleState>()(
  persist(
    (set) => ({
      bundles: {},
      sending: {},
      // The bundle goes to one agent: the last one picked.
      add: (worktreeId, target, comment) =>
        set((state) => ({
          bundles: {
            ...state.bundles,
            [worktreeId]: {
              to: target.name,
              ticketId: target.ticketId,
              comments: [
                ...(state.bundles[worktreeId]?.comments ?? []),
                { ...comment, id: createNonSecureContextUuid() }
              ]
            }
          }
        })),
      remove: (worktreeId, ids) =>
        set((state) => {
          const { [worktreeId]: bundle, ...rest } = state.bundles
          const comments = bundle?.comments.filter((comment) => !ids.includes(comment.id)) ?? []
          return {
            bundles: comments.length ? { ...rest, [worktreeId]: { ...bundle, comments } } : rest
          }
        }),
      setSending: (worktreeId, sending) =>
        set((state) => ({ sending: { ...state.sending, [worktreeId]: sending } }))
    }),
    {
      name: 'quibo.review-bundles',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ bundles: state.bundles })
    }
  )
)
