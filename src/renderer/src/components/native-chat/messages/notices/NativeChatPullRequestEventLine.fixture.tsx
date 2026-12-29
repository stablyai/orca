import { defineFixture } from '../../../../component-fixtures/component-fixture'
import {
  PULL_REQUEST_EVENT_PRESENTATION,
  foldPullRequestEventMessages
} from '../../../../../../shared/native-chat/transcript/notices/native-chat-pull-request-event'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatPullRequestEventLine } from './NativeChatPullRequestEventLine'
import { NativeChatOpenedPullRequestCard } from '../../tools/pull-requests/NativeChatOpenedPullRequestCard'

// Journal keys percent-encode the line's client message id, as the host writes them.
const MESSAGE_ID = 'orca:pr-event%3Agithub.com%2Fstablyai%2Forca%233%3A8d5f74b3c0e1d2f3%3A1'
const AT = Date.parse('2026-11-18T18:20:00Z')
const LONG_MESSAGE_ID =
  'orca:pr-event%3Agithub.com%2Fstablyai%2Fsome-very-long-repository-name%2312345%3Aabc1234def5678%3A1'

function prEventMessage(
  pr: number,
  sha: string,
  tone: 'success' | 'failure',
  offsetMinutes: number
): NativeChatMessage {
  const lead = tone === 'failure' ? 'CI failing on' : 'CI green on'
  const ts = AT + offsetMinutes * 60_000
  return {
    id: `orca:pr-event%3Agithub.com%2Fstablyai%2Forca%23${pr}%3A${sha}%3A1`,
    role: 'system',
    source: 'transcript',
    timestamp: ts,
    blocks: [
      {
        type: 'text',
        presentation: PULL_REQUEST_EVENT_PRESENTATION,
        tone,
        text: `${lead} orca#${pr} at ${sha.slice(0, 7)}`,
        ciResultAt: ts
      }
    ]
  }
}

const GREEN_BURST_RAW = [
  prEventMessage(101, 'a1b2c3d4e5f601', 'success', 0),
  prEventMessage(101, 'b2c3d4e5f60102', 'success', 2),
  prEventMessage(102, 'c3d4e5f6010203', 'success', 4),
  prEventMessage(103, 'd4e5f601020304', 'success', 6),
  prEventMessage(103, 'e5f60102030405', 'success', 8)
]
const [GREEN_BURST_FOLDED] = foldPullRequestEventMessages(GREEN_BURST_RAW)

const MIXED_BURST_RAW = [
  prEventMessage(101, 'a1b2c3d4e5f601', 'failure', 0),
  prEventMessage(102, 'c3d4e5f6010203', 'success', 2),
  prEventMessage(103, 'd4e5f601020304', 'success', 4)
]
const [MIXED_BURST_FOLDED] = foldPullRequestEventMessages(MIXED_BURST_RAW)

function expandGroup(frame: HTMLElement): void {
  frame.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click()
}

// Keyboard focus shows the Hide button, as card hover does, without a pointer in the headless shot.
function focusHide(frame: HTMLElement): void {
  frame.ownerDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
  frame
    .querySelector<HTMLButtonElement>('button[aria-label="Don\'t show CI result lines"]')
    ?.focus()
}

export const failingBesideOpenedCard = defineFixture({
  width: 560,
  render: () => (
    <div className="space-y-2">
      <NativeChatOpenedPullRequestCard
        pullRequests={[
          {
            provider: 'github',
            url: 'https://github.com/stablyai/orca/pull/3',
            slug: { owner: 'stablyai', repo: 'orca' },
            number: 3
          }
        ]}
      />
      <NativeChatPullRequestEventLine
        block={{ type: 'text', text: 'CI failing on orca#3 at 8d5f74b', tone: 'failure' }}
        messageId={MESSAGE_ID}
        timestamp={AT}
      />
    </div>
  )
})
export const greenHideShown = defineFixture({
  width: 560,
  render: () => (
    <NativeChatPullRequestEventLine
      block={{ type: 'text', text: 'CI green on orca#3 at 8d5f74b', tone: 'success' }}
      messageId={MESSAGE_ID}
      timestamp={AT}
    />
  ),
  interact: focusHide
})
export const narrowLongHideShown = defineFixture({
  width: 340,
  render: () => (
    <NativeChatPullRequestEventLine
      block={{
        type: 'text',
        text: 'CI failing on some-very-long-repository-name#12345 at abc1234',
        tone: 'failure'
      }}
      messageId={LONG_MESSAGE_ID}
      timestamp={AT}
    />
  ),
  interact: focusHide
})
export const groupedGreenBurst = defineFixture({
  width: 560,
  render: () => {
    const block = GREEN_BURST_FOLDED!.blocks[0]!
    if (block.type !== 'text') {
      return null
    }
    return (
      <NativeChatPullRequestEventLine
        block={block}
        messageId={GREEN_BURST_FOLDED!.id}
        timestamp={GREEN_BURST_FOLDED!.timestamp}
      />
    )
  }
})
export const groupedGreenBurstExpanded = defineFixture({
  width: 560,
  render: () => {
    const block = GREEN_BURST_FOLDED!.blocks[0]!
    if (block.type !== 'text') {
      return null
    }
    return (
      <NativeChatPullRequestEventLine
        block={block}
        messageId={GREEN_BURST_FOLDED!.id}
        timestamp={GREEN_BURST_FOLDED!.timestamp}
      />
    )
  },
  interact: expandGroup
})
export const groupedMixedFailureBurst = defineFixture({
  width: 560,
  render: () => {
    const block = MIXED_BURST_FOLDED!.blocks[0]!
    if (block.type !== 'text') {
      return null
    }
    return (
      <NativeChatPullRequestEventLine
        block={block}
        messageId={MIXED_BURST_FOLDED!.id}
        timestamp={MIXED_BURST_FOLDED!.timestamp}
      />
    )
  }
})
