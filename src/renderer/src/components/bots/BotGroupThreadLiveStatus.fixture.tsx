import { useMemo, useState } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { NativeChatMentionNamesContext } from '../native-chat/native-chat-markdown-mentions'
import { NativeChatTranscriptColumn } from '../native-chat/NativeChatTranscriptColumn'
import { BOT_GROUP_TRANSCRIPT_COLUMN_CLASS } from '../native-chat/appearance/native-chat-appearance-style'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { BotGroupThreadTree } from './BotGroupThreadTree'
import {
  buildActiveResidentBotTurnScenario,
  buildCollapsedActiveSubtreeScenario,
  buildWaitingOnWorkersScenario,
  LIVE_STATUS_FIXTURE_GROUP_ID
} from './bot-group-thread-live-status-fixture-data'

const EMPTY_SESSIONS = new Map()
const EMPTY_FILE_CONTEXTS = new Map()
const EMPTY_COLLAPSED = new Set<string>()
const NOOP = (): void => {}
const FIXTURE_ROOM_LINKS = {
  onLinkClick: NOOP,
  request: NOOP,
  rootRef: { current: null }
}
const MENTION_NAMES = ['Release Bot', 'Code Reviewer', 'Test Runner']

function FixtureFrame({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <NativeChatMentionNamesContext.Provider value={MENTION_NAMES}>
      <div
        data-native-chat-root=""
        className="relative flex flex-col bg-chat-canvas text-chat-foreground"
      >
        <div className="px-4 py-5">
          <NativeChatTranscriptColumn className={BOT_GROUP_TRANSCRIPT_COLUMN_CLASS}>
            {children}
          </NativeChatTranscriptColumn>
        </div>
      </div>
    </NativeChatMentionNamesContext.Provider>
  )
}

function ActiveResidentBotTurnView(): React.JSX.Element {
  const scenario = useMemo(() => buildActiveResidentBotTurnScenario(), [])
  const [rows] = useState(() => new BotGroupTranscriptRows())
  return (
    <FixtureFrame>
      <BotGroupThreadTree
        forest={scenario.forest}
        hostId="local"
        groupId={LIVE_STATUS_FIXTURE_GROUP_ID}
        tabId="tab-live-1"
        isVisible
        sessions={scenario.sessions}
        fileContexts={EMPTY_FILE_CONTEXTS}
        roomContext={null}
        roomLinks={FIXTURE_ROOM_LINKS}
        roomRows={rows}
        ownerRows={scenario.ownerRows}
        collapsedIds={EMPTY_COLLAPSED}
        onToggleCollapse={NOOP}
        onStop={NOOP}
        onReplyToMessage={NOOP}
        onReplyToBot={NOOP}
        scrollMessageToTop={NOOP}
      />
    </FixtureFrame>
  )
}

function WaitingOnWorkersView(): React.JSX.Element {
  const scenario = useMemo(() => buildWaitingOnWorkersScenario(), [])
  const [rows] = useState(() => new BotGroupTranscriptRows())
  return (
    <FixtureFrame>
      <BotGroupThreadTree
        forest={scenario.forest}
        hostId="local"
        groupId={LIVE_STATUS_FIXTURE_GROUP_ID}
        tabId="tab-live-2"
        isVisible
        sessions={EMPTY_SESSIONS}
        workersByDispatchId={scenario.workersByDispatchId}
        fileContexts={EMPTY_FILE_CONTEXTS}
        roomContext={null}
        roomLinks={FIXTURE_ROOM_LINKS}
        roomRows={rows}
        ownerRows={scenario.ownerRows}
        collapsedIds={EMPTY_COLLAPSED}
        onToggleCollapse={NOOP}
        onStop={NOOP}
        onReplyToMessage={NOOP}
        onReplyToBot={NOOP}
        scrollMessageToTop={NOOP}
      />
    </FixtureFrame>
  )
}

function CollapsedActiveSubtreeView(): React.JSX.Element {
  const scenario = useMemo(() => buildCollapsedActiveSubtreeScenario(), [])
  const [rows] = useState(() => new BotGroupTranscriptRows())
  return (
    <FixtureFrame>
      <BotGroupThreadTree
        forest={scenario.forest}
        hostId="local"
        groupId={LIVE_STATUS_FIXTURE_GROUP_ID}
        tabId="tab-live-3"
        isVisible
        sessions={scenario.sessions}
        workersByDispatchId={scenario.workersByDispatchId}
        fileContexts={EMPTY_FILE_CONTEXTS}
        roomContext={null}
        roomLinks={FIXTURE_ROOM_LINKS}
        roomRows={rows}
        ownerRows={scenario.ownerRows}
        collapsedIds={scenario.collapsedIds}
        onToggleCollapse={NOOP}
        onStop={NOOP}
        onReplyToMessage={NOOP}
        onReplyToBot={NOOP}
        scrollMessageToTop={NOOP}
      />
    </FixtureFrame>
  )
}

/** 1 · Active resident bot turn with 24px bottom-right cutout spinner + live duration and vertical threadline below. */
export const activeResidentBotTurn = defineFixture({
  width: 760,
  render: () => <ActiveResidentBotTurnView />
})

/** 2 · Resident bots finished their turns while waiting on 1 worker and 2 workers, plus a settled turn with no spinner. */
export const waitingOnWorkers = defineFixture({
  width: 760,
  render: () => <WaitingOnWorkersView />
})

/** 3 · Open tooltip on "Waiting for 2 workers…" showing worker titles, agent roles, and elapsed durations. */
export const waitingOnWorkersTooltip = defineFixture({
  width: 760,
  render: () => <WaitingOnWorkersView />,
  interact: async (frame) => {
    const trigger = frame.querySelector<HTMLElement>('[data-turn-waiting-workers="2"]')
    if (!trigger) {
      throw new Error('Missing waiting-for-2-workers trigger')
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    trigger.focus()
    for (let attempt = 0; attempt < 20; attempt++) {
      if (document.querySelector('[data-slot="tooltip-content"]')) {
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error('Worker waiting tooltip did not open')
  }
})

/** 4 · Collapsed ⊕ summary rows with synchronized bottom-right spinner on running/worker-waiting branches vs quiet branch. */
export const collapsedActiveSubtree = defineFixture({
  width: 760,
  render: () => <CollapsedActiveSubtreeView />
})
