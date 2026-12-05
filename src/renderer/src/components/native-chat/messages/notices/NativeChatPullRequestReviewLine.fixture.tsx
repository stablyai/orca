import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { agentJournalItemKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  pullRequestReviewClientMessageId,
  pullRequestReviewText,
  type PullRequestReviewIdentity
} from '../../../../../../shared/native-chat/transcript/notices/native-chat-pull-request-review'
import { NativeChatPullRequestEventLine } from './NativeChatPullRequestEventLine'
import { NativeChatPullRequestReviewLine } from './NativeChatPullRequestReviewLine'

const AT = Date.parse('2026-11-18T18:20:00Z')
const PR = { forgeHost: 'github.com', owner: 'stablyai', repo: 'orca', number: 3 }

function line(review: PullRequestReviewIdentity, minutes: number): React.JSX.Element {
  const tone =
    review.verdict === 'approved'
      ? 'success'
      : review.verdict === 'changes_requested'
        ? 'failure'
        : undefined
  return (
    <NativeChatPullRequestReviewLine
      block={{ type: 'text', text: pullRequestReviewText(review), ...(tone ? { tone } : {}) }}
      messageId={agentJournalItemKey({
        provider: 'orca',
        clientMessageId: pullRequestReviewClientMessageId(review)
      })}
      timestamp={AT + minutes * 60_000}
    />
  )
}

export const reviewRounds = defineFixture({
  width: 560,
  render: () => (
    <div className="space-y-2">
      <NativeChatPullRequestEventLine
        block={{ type: 'text', text: 'CI green on orca#3 at 8d5f74b', tone: 'success' }}
        messageId="orca:pr-event%3Agithub.com%2Fstablyai%2Forca%233%3A8d5f74b3c0e1d2f3%3A1"
        timestamp={AT}
      />
      {line(
        { ...PR, reviewId: 101, verdict: 'changes_requested', reviewer: 'octocat', comments: 6 },
        12
      )}
      {line(
        { ...PR, reviewId: 102, verdict: 'commented', reviewer: 'coderabbitai[bot]', comments: 1 },
        14
      )}
      {line({ ...PR, reviewId: 103, verdict: 'approved', reviewer: 'octocat', comments: 0 }, 47)}
    </div>
  )
})

export const narrowLong = defineFixture({
  width: 340,
  render: () =>
    line(
      {
        ...PR,
        repo: 'some-very-long-repository-name',
        number: 12345,
        reviewId: 104,
        verdict: 'changes_requested',
        reviewer: 'a-reviewer-with-a-long-login',
        comments: 12
      },
      0
    )
})
