import { useMemo, useState } from 'react'
import { SendHorizontal } from 'lucide-react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { NativeChatMentionNamesContext } from '../native-chat/native-chat-markdown-mentions'
import { NativeChatTranscriptColumn } from '../native-chat/NativeChatTranscriptColumn'
import { BOT_GROUP_TRANSCRIPT_COLUMN_CLASS } from '../native-chat/appearance/native-chat-appearance-style'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { BotGroupThreadTree } from './BotGroupThreadTree'
import { BotGroupReplyBanner, type BotGroupReplyTarget } from './BotGroupReplyBanner'
import { BotGroupNewReplyPill, type BotGroupNewReplyNotice } from './BotGroupNewReplyPill'
import {
  buildCollapsedAndDepthCapScenario,
  buildOffPageParentScenario,
  buildSecondBotTurnScenario,
  FIXTURE_BOTS
} from './bot-group-thread-tree-fixture-data'

const EMPTY_SESSIONS = new Map()
const EMPTY_FILE_CONTEXTS = new Map()
const NOOP = (): void => {}
const FIXTURE_ROOM_LINKS = {
  onLinkClick: NOOP,
  request: NOOP,
  rootRef: { current: null }
}

const MENTION_NAMES = ['Release Bot', 'Code Reviewer', 'Test Runner']

function FixtureFrame({
  children,
  overlay,
  footer
}: {
  children: React.ReactNode
  overlay?: React.ReactNode
  footer?: React.ReactNode
}): React.JSX.Element {
  return (
    <NativeChatMentionNamesContext.Provider value={MENTION_NAMES}>
      <div
        data-native-chat-root=""
        className="relative flex flex-col bg-chat-canvas text-chat-foreground"
      >
        {overlay}
        <div className="px-4 py-5">
          <NativeChatTranscriptColumn className={BOT_GROUP_TRANSCRIPT_COLUMN_CLASS}>
            {children}
          </NativeChatTranscriptColumn>
        </div>
        {footer ? (
          <div className="border-t border-border/60 bg-chat-canvas/95 px-4 pt-2.5 pb-4">
            {footer}
          </div>
        ) : null}
      </div>
    </NativeChatMentionNamesContext.Provider>
  )
}

function UnifiedBottomComposerPreview({
  replyTarget,
  onCancelReply,
  draftText
}: {
  replyTarget: BotGroupReplyTarget | null
  onCancelReply: () => void
  draftText: string
}): React.JSX.Element {
  return (
    <div>
      <BotGroupReplyBanner target={replyTarget} onCancel={onCancelReply} />
      <div className="mx-auto flex w-full max-w-(--chat-content-max-width) items-center gap-2 rounded-xl border border-chat-composer-border bg-chat-composer-surface px-3.5 py-2.5 text-sm text-chat-foreground shadow-xs">
        <span className="min-w-0 flex-1 truncate">{draftText}</span>
        <span
          aria-hidden
          className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-foreground text-background"
        >
          <SendHorizontal className="size-3.5" />
        </span>
      </div>
    </div>
  )
}

function SecondBotTurnReplyView(): React.JSX.Element {
  const scenario = useMemo(() => buildSecondBotTurnScenario({ includeSecondTopic: false }), [])
  const [rows] = useState(() => new BotGroupTranscriptRows())
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [replyTarget, setReplyTarget] = useState<BotGroupReplyTarget | null>({
    messageId: 'msg-release',
    operationId: 'op-reviewer-1',
    botId: FIXTURE_BOTS.reviewer.botId,
    authorName: FIXTURE_BOTS.reviewer.botName,
    previewText:
      'One blocker left: the index backfill holds a write lock for ~400ms on large workspaces.'
  })

  const toggleCollapse = (branchId: string): void => {
    setCollapsedIds((prev) => {
      const next = new Set(prev)
      if (next.has(branchId)) {
        next.delete(branchId)
      } else {
        next.add(branchId)
      }
      return next
    })
  }

  const previewDraft = replyTarget?.botId
    ? `@${replyTarget.authorName} Should we also add a timeout guard per batch?`
    : 'Should we also add a timeout guard per batch?'

  return (
    <FixtureFrame
      footer={
        <UnifiedBottomComposerPreview
          replyTarget={replyTarget}
          onCancelReply={() => setReplyTarget(null)}
          draftText={previewDraft}
        />
      }
    >
      <BotGroupThreadTree
        forest={scenario.forest}
        hostId="local"
        groupId="group-release-eng"
        tabId="tab-fixture-1"
        isVisible
        sessions={EMPTY_SESSIONS}
        fileContexts={EMPTY_FILE_CONTEXTS}
        roomContext={null}
        roomLinks={FIXTURE_ROOM_LINKS}
        roomRows={rows}
        ownerRows={scenario.ownerRows}
        collapsedIds={collapsedIds}
        onToggleCollapse={toggleCollapse}
        onStop={NOOP}
        onReplyToMessage={setReplyTarget}
        onReplyToBot={NOOP}
        scrollMessageToTop={NOOP}
      />
    </FixtureFrame>
  )
}

function OffPageEarlierParentView(): React.JSX.Element {
  const scenario = useMemo(() => buildOffPageParentScenario(), [])
  const [rows] = useState(() => new BotGroupTranscriptRows())
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set())

  const toggleCollapse = (branchId: string): void => {
    setCollapsedIds((prev) => {
      const next = new Set(prev)
      if (next.has(branchId)) {
        next.delete(branchId)
      } else {
        next.add(branchId)
      }
      return next
    })
  }

  return (
    <FixtureFrame>
      <BotGroupThreadTree
        forest={scenario.forest}
        hostId="local"
        groupId="group-release-eng"
        tabId="tab-fixture-2"
        isVisible
        sessions={EMPTY_SESSIONS}
        fileContexts={EMPTY_FILE_CONTEXTS}
        roomContext={null}
        roomLinks={FIXTURE_ROOM_LINKS}
        roomRows={rows}
        ownerRows={scenario.ownerRows}
        collapsedIds={collapsedIds}
        onToggleCollapse={toggleCollapse}
        onStop={NOOP}
        onReplyToMessage={NOOP}
        onReplyToBot={NOOP}
        onLoadEarlier={NOOP}
        scrollMessageToTop={NOOP}
      />
    </FixtureFrame>
  )
}

function CollapsedAndDepthCapView(): React.JSX.Element {
  const scenario = useMemo(() => buildCollapsedAndDepthCapScenario(), [])
  const [rows] = useState(() => new BotGroupTranscriptRows())
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(
    () => new Set(['msg-collapsed-topic'])
  )

  const toggleCollapse = (branchId: string): void => {
    setCollapsedIds((prev) => {
      const next = new Set(prev)
      if (next.has(branchId)) {
        next.delete(branchId)
      } else {
        next.add(branchId)
      }
      return next
    })
  }

  return (
    <FixtureFrame>
      <BotGroupThreadTree
        forest={scenario.forest}
        hostId="local"
        groupId="group-release-eng"
        tabId="tab-fixture-3"
        isVisible
        sessions={EMPTY_SESSIONS}
        fileContexts={EMPTY_FILE_CONTEXTS}
        roomContext={null}
        roomLinks={FIXTURE_ROOM_LINKS}
        roomRows={rows}
        ownerRows={scenario.ownerRows}
        collapsedIds={collapsedIds}
        hoveredRailId="msg-deep-root"
        onToggleCollapse={toggleCollapse}
        onStop={NOOP}
        onReplyToMessage={NOOP}
        onReplyToBot={NOOP}
        scrollMessageToTop={NOOP}
      />
    </FixtureFrame>
  )
}

function OffViewportJumpPillView(): React.JSX.Element {
  const scenario = useMemo(() => buildSecondBotTurnScenario(), [])
  const [rows] = useState(() => new BotGroupTranscriptRows())
  const [notice, setNotice] = useState<BotGroupNewReplyNotice | null>({
    nodeId: 'turn:op-reviewer-2',
    direction: 'up',
    authorName: FIXTURE_BOTS.reviewer.botName,
    avatar: FIXTURE_BOTS.reviewer.avatar,
    topicPreview: 'Can we cut the v2.4 release candidate today?',
    count: 2,
    kind: 'reply'
  })

  return (
    <FixtureFrame
      overlay={
        <BotGroupNewReplyPill
          notice={notice}
          onView={() => setNotice(null)}
          onDismiss={() => setNotice(null)}
        />
      }
    >
      <div className="pt-8">
        <BotGroupThreadTree
          forest={scenario.forest}
          hostId="local"
          groupId="group-release-eng"
          tabId="tab-fixture-4"
          isVisible
          sessions={EMPTY_SESSIONS}
          fileContexts={EMPTY_FILE_CONTEXTS}
          roomContext={null}
          roomLinks={FIXTURE_ROOM_LINKS}
          roomRows={rows}
          ownerRows={scenario.ownerRows}
          collapsedIds={new Set()}
          highlightedNodeId="turn:op-reviewer-2"
          onToggleCollapse={NOOP}
          onStop={NOOP}
          onReplyToMessage={NOOP}
          onReplyToBot={NOOP}
          scrollMessageToTop={NOOP}
        />
      </div>
    </FixtureFrame>
  )
}

/** 1 · Multi-bot room with reply nested directly under the 2nd bot answer + unified bottom composer banner. */
export const secondBotTurnReply = defineFixture({
  width: 760,
  render: () => <SecondBotTurnReplyView />
})

/** 2 · Off-page earlier parent placeholder (#56775) keeping recent replies grouped instead of floating to top. */
export const offPageEarlierParent = defineFixture({
  width: 760,
  render: () => <OffPageEarlierParentView />
})

/** 3 · Collapsed ⊕ summary row, always-visible ⊖ rail, leaf without ⊖, and depth > 3 continuation with code block. */
export const collapsedAndDepthCap = defineFixture({
  width: 760,
  render: () => <CollapsedAndDepthCapView />
})

/** 4 · Plan A floating off-viewport new-reply jump pill with target highlight ring. */
export const offViewportJumpPill = defineFixture({
  width: 760,
  render: () => <OffViewportJumpPillView />
})
