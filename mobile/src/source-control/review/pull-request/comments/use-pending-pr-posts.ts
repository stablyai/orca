import { useCallback, useMemo, useRef, useState } from 'react'
import type { PRComment } from '../../../../../../src/shared/github/comments/comment-types'
import type { PrCommentWrite } from './pr-comment-writes'

/** A comment or reply on its way: drawn at once, until its answer. */
export type PendingPrPost = {
  /** Negative, so it never matches a GitHub comment id. */
  id: number
  pr: string | null
  /** The thread's root comment; null for a new comment on the pull request. */
  replyTo: number | null
  body: string
  /** Its comment on GitHub, once that answered. */
  commentId?: number
}

/** The posts to draw under `replyTo`: those whose comment is not among `comments` yet. */
export function postsOnTheirWay(
  posts: readonly PendingPrPost[],
  replyTo: number | null,
  comments: readonly PRComment[] = []
): PendingPrPost[] {
  return posts.filter(
    (post) => post.replyTo === replyTo && !comments.some((comment) => comment.id === post.commentId)
  )
}

/** `pr`: the pull request on screen; another one's posts are not shown. */
export function usePendingPrPosts(pr: string | null) {
  const [posts, setPendingPosts] = useState<readonly PendingPrPost[]>([])
  const pendingPosts = useMemo(() => posts.filter((post) => post.pr === pr), [posts, pr])
  const lastId = useRef(0)
  /** Shows what a write posts: `posted` names its comment, `end` takes it away. */
  const showPending = useCallback(
    (write: PrCommentWrite) => {
      if (write.kind !== 'reply' && write.kind !== 'root') {
        return null
      }
      lastId.current -= 1
      const id = lastId.current
      const replyTo = write.kind === 'reply' ? write.params.commentId : null
      setPendingPosts((posts) => [...posts, { id, pr, replyTo, body: write.params.body }])
      return {
        posted: (commentId: number) =>
          setPendingPosts((posts) =>
            posts.map((post) => (post.id === id ? { ...post, commentId } : post))
          ),
        // The query cache tells its readers in a timer, so the real comment is drawn before this one goes.
        end: () =>
          setTimeout(() => setPendingPosts((posts) => posts.filter((post) => post.id !== id)), 0)
      }
    },
    [pr]
  )
  return { pendingPosts, showPending }
}
