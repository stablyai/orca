// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import { getIssueConversationEntries } from './issue-conversation-entries'
import { ConversationTabActivity } from './conversation-tab-activity'
import { TooltipProvider } from '@/components/ui/tooltip'

vi.mock('@/components/comment-markdown/CommentMarkdown', () => ({
  default: ({ content }: { content: string }) => <p>{content}</p>
}))
vi.mock('@/components/github/CommentCodeContext', () => ({ CommentCodeContext: () => null }))
vi.mock('@/components/github/CommentReactions', () => ({ CommentReactions: () => null }))

afterEach(cleanup)

const comment = (id: number, body: string, isResolved?: boolean): PRComment => ({
  id,
  author: 'someone',
  authorAvatarUrl: '',
  body,
  createdAt: '2026-12-23T10:00:00Z',
  url: `https://github.com/acme/app/issues/7#issuecomment-${id}`,
  ...(isResolved ? { isResolved: true } : {})
})

const comments = [comment(1, 'hidden spam', true), comment(2, 'visible reply')]

function renderActivity() {
  return render(
    <TooltipProvider>
      <ConversationTabActivity
        item={{
          id: 'issue-7',
          type: 'issue',
          number: 7,
          title: 'Title',
          state: 'open',
          url: 'https://github.com/acme/app/issues/7',
          labels: [],
          updatedAt: '2026-12-23T10:00:00Z',
          author: 'someone',
          repoId: 'repo-1'
        }}
        comments={comments}
        commentFilter="all"
        commentCounts={{ all: 2, bot: 0, human: 2 }}
        visibleComments={comments}
        visibleCommentGroups={[]}
        resolvedTimelineItemsLength={0}
        issueConversationEntries={getIssueConversationEntries(comments, [])}
        commentCardProps={{
          repoPath: null,
          repoId: '',
          prNumber: 7,
          prRepo: null,
          files: [],
          headSha: undefined,
          baseSha: undefined,
          markdownGitHubRepo: null,
          onToggleReply: vi.fn(),
          onReply: async () => true,
          onCancelReply: vi.fn()
        }}
        resolvedReplyingTo={null}
        onCommentFilterChange={vi.fn()}
      />
    </TooltipProvider>
  )
}

it('folds a comment hidden on GitHub and leaves the others open', () => {
  renderActivity()

  expect(screen.getByText('visible reply')).toBeTruthy()
  expect(screen.queryByText('hidden spam')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: /someone/ }))
  expect(screen.getByText('hidden spam')).toBeTruthy()
})
