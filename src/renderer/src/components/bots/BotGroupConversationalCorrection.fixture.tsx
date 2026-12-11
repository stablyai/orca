import { useEffect, useRef, useState } from 'react'
import {
  botGroupOwnerMessageBlocks,
  buildBotGroupThreadForest,
  type BotGroupMessage
} from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { NativeChatTranscriptColumn } from '../native-chat/NativeChatTranscriptColumn'
import { BOT_GROUP_TRANSCRIPT_COLUMN_CLASS } from '../native-chat/appearance/native-chat-appearance-style'
import { BotGroupNewReplyPill } from './BotGroupNewReplyPill'
import { BotGroupThreadTree } from './BotGroupThreadTree'
import { FIXTURE_BOTS } from './bot-group-thread-tree-fixture-data'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { useBotGroupThreadNavigation } from './use-bot-group-thread-navigation'

const GROUP_ID = 'release-planning'
const FIXTURE_TIME = Date.UTC(2026, 11, 11, 14, 20)
const NOOP = () => {}
const EMPTY = new Map()
const ROOM_LINKS = { onLinkClick: NOOP, request: NOOP, rootRef: { current: null } }
const PLACEMENT_EVENT = 'fixture-bot-group-placement-changed'

function post(
  id: string,
  sequence: number,
  text: string,
  extra: Partial<BotGroupMessage> = {}
): BotGroupMessage {
  return {
    id,
    sequence,
    text,
    groupId: GROUP_ID,
    createdAt: FIXTURE_TIME + sequence * 60000,
    author: { kind: 'owner' },
    turns: [],
    ...extra
  }
}

function exchange(id: string, sequence: number, text: string, reply: string) {
  return post(id, sequence, text, {
    turns: [{ ...FIXTURE_BOTS.reviewer, operationId: `reply-${id}`, reply, outcome: 'success' }]
  })
}

function Room({
  messages,
  scrolling
}: {
  messages: BotGroupMessage[]
  scrolling?: 'notice' | 'jump'
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [moved, setMoved] = useState(false)
  const [rows] = useState(() => new BotGroupTranscriptRows())
  useEffect(() => {
    const move = () => setMoved(true)
    window.addEventListener(PLACEMENT_EVENT, move)
    return () => window.removeEventListener(PLACEMENT_EVENT, move)
  }, [])
  const current = messages.map((message) =>
    moved && message.id === 'late-post'
      ? { ...message, displayPlacement: { kind: 'attach' as const, messageId: 'release' } }
      : message
  )
  const forest = buildBotGroupThreadForest(current, [])
  const ownerRows = new Map(
    current
      .filter((message) => message.author.kind === 'owner')
      .map((message) => [
        message.id,
        {
          id: message.id,
          role: 'user',
          blocks: botGroupOwnerMessageBlocks(message),
          timestamp: message.createdAt,
          source: 'transcript'
        } satisfies NativeChatMessage
      ])
  )
  const navigation = useBotGroupThreadNavigation({ roomId: GROUP_ID, forest, scrollRef })
  return (
    <section data-native-chat-root="" className="relative bg-chat-canvas text-chat-foreground">
      <BotGroupNewReplyPill
        notice={navigation.newReplyNotice}
        onView={navigation.viewNewReply}
        onDismiss={navigation.dismissNewReply}
      />
      <div
        ref={scrollRef}
        data-fixture-scroll=""
        className={
          scrolling === 'notice'
            ? 'h-[520px] overflow-y-auto scrollbar-sleek'
            : scrolling === 'jump'
              ? 'h-[420px] overflow-y-auto scrollbar-sleek'
              : undefined
        }
      >
        <div className="px-4 py-5">
          <NativeChatTranscriptColumn className={BOT_GROUP_TRANSCRIPT_COLUMN_CLASS}>
            <BotGroupThreadTree
              forest={forest}
              hostId="local"
              groupId={GROUP_ID}
              tabId="correction-fixture"
              isVisible
              sessions={EMPTY}
              fileContexts={EMPTY}
              roomContext={null}
              roomLinks={ROOM_LINKS}
              roomRows={rows}
              ownerRows={ownerRows}
              collapsedIds={navigation.collapsedIds}
              highlightedNodeId={navigation.highlightedNodeId}
              onToggleCollapse={navigation.toggleCollapse}
              onExpandBranch={navigation.expandBranch}
              onStop={NOOP}
              onReplyToMessage={NOOP}
              onReplyToBot={NOOP}
              scrollMessageToTop={NOOP}
            />
          </NativeChatTranscriptColumn>
        </div>
      </div>
    </section>
  )
}

export const moveAndSplit = defineFixture({
  width: 760,
  render: () => (
    <Room
      messages={[
        post('release', 1, 'Release checklist'),
        post('verification', 2, 'Verify the release artifacts before publishing.', {
          displayPlacement: { kind: 'attach', messageId: 'release' }
        }),
        exchange(
          'move',
          3,
          'Move the previous message under the release checklist.',
          'I moved the artifact verification message under Release checklist.'
        ),
        post('signing', 4, 'Signing issue', { displayPlacement: { kind: 'root' } }),
        post('signing-detail', 5, 'The Windows certificate expires on Friday.', {
          displayPlacement: { kind: 'attach', messageId: 'signing' }
        }),
        {
          ...exchange(
            'split',
            6,
            'Split that into a new topic.',
            'I made Signing issue its own topic and kept its replies with it.'
          ),
          displayPlacement: { kind: 'attach', messageId: 'signing' }
        }
      ]}
    />
  )
})

export const takeoverAndClarification = defineFixture({
  width: 760,
  render: () => (
    <Room
      messages={[
        post('release', 1, 'Release validation'),
        exchange(
          'takeover',
          2,
          'Have Release Bot take over the release validation topic.',
          'I invited Release Bot to take over. Test Runner is still checking the installers.'
        ),
        exchange(
          'ambiguous',
          3,
          'Move that message.',
          'Which message should I move, and which topic should it go under?'
        )
      ]}
    />
  )
})

const jumpMessages = [
  post('release', 1, 'Release checklist'),
  post('release-detail', 2, 'The signed installers are ready to validate.', {
    displayPlacement: { kind: 'attach', messageId: 'release' }
  }),
  ...[
    'Preview app loading on Windows',
    'Update the migration guide',
    'Improve keyboard navigation',
    'Confirm the deployment schedule',
    'Audit the installer manifest',
    'Triage the remaining crash reports',
    'Prepare the support handover',
    'Publish updated screenshots',
    'Verify the changelog',
    'Check the next sprint milestones',
    'Update the status page'
  ].map((title, index) => post(`topic-${index}`, index + 3, title)),
  post('late-post', 14, 'Did the installer checks pass for the release?')
]

async function afterPaint(until: () => boolean) {
  const deadline = performance.now() + 5000
  while (!until()) {
    if (performance.now() > deadline) {
      throw new Error('The thread navigation did not finish.')
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }
}

async function showJumpPill(frame: HTMLElement) {
  const scroller = frame.querySelector('[data-fixture-scroll]')
  const collapse = frame.querySelector('[data-thread-root="release"] [data-threadline-button]')
  if (!(scroller instanceof HTMLElement) || !(collapse instanceof HTMLButtonElement)) {
    throw new Error('The release topic is not ready.')
  }
  const roots = () =>
    Array.from(frame.querySelectorAll('[data-thread-root]'), (root) =>
      root.getAttribute('data-thread-root')
    ).filter((id) => id !== 'late-post')
  const before = roots()
  collapse.click()
  await afterPaint(() =>
    Boolean(frame.querySelector('[data-thread-root="release"] [data-thread-collapsed-pill]'))
  )
  scroller.scrollTop = scroller.scrollHeight
  window.dispatchEvent(new Event(PLACEMENT_EVENT))
  await afterPaint(() => Boolean(frame.querySelector('[data-bot-group-pill-kind="grouped"]')))
  if (JSON.stringify(roots()) !== JSON.stringify(before)) {
    throw new Error('Grouping the message changed the order of the other topics.')
  }
  return scroller
}

export const groupedOffscreen = defineFixture({
  width: 760,
  render: () => <Room messages={jumpMessages} scrolling="notice" />,
  interact: async (frame) => {
    await showJumpPill(frame)
  }
})

export const viewGroupedMessage = defineFixture({
  width: 760,
  render: () => <Room messages={jumpMessages} scrolling="jump" />,
  interact: async (frame) => {
    const scroller = await showJumpPill(frame)
    const view = frame.querySelector('[data-bot-group-pill-kind="grouped"] button')
    if (!(view instanceof HTMLButtonElement) || view.textContent !== 'View') {
      throw new Error('The grouped message has no View button.')
    }
    view.click()
    await afterPaint(() => {
      const target = frame.querySelector(
        '[data-thread-root="release"] [data-thread-node-id="late-post"][data-thread-highlighted="true"]'
      )
      if (!target || target.closest('[hidden], [data-thread-until-found="hidden"]')) {
        return false
      }
      const viewport = scroller.getBoundingClientRect()
      const bounds = target.getBoundingClientRect()
      return bounds.top >= viewport.top && bounds.bottom <= viewport.bottom
    })
  }
})
