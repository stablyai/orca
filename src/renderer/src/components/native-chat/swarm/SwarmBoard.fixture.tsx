import { defineFixture } from '@/component-fixtures/component-fixture'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '../appearance/native-chat-appearance-style'
import { SwarmBoardSheet, type SwarmBoardTab } from './SwarmBoardSheet'
import { SwarmStatusStrip } from './SwarmStatusStrip'
import {
  createSeededSwarmSnapshot,
  createSeededSwarmState,
  FIXTURE_TARGET
} from './swarm-board-data-fixtures'

function StripFrame({ withAttention = false }: { withAttention?: boolean }): React.JSX.Element {
  const snapshot = createSeededSwarmSnapshot({ withAttention })
  return (
    <div
      data-native-chat-root="true"
      className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} flex flex-col py-3`}
      style={nativeChatAppearanceStyle({})}
    >
      <SwarmStatusStrip snapshot={snapshot} onOpenBoard={() => {}} onSelectMember={() => {}} />
      <div className="px-3 pt-2 sm:px-4">
        <div className="mx-auto h-16 w-full max-w-(--chat-content-max-width) rounded-xl border border-chat-composer-border bg-chat-composer-surface px-3 py-2 text-sm text-chat-foreground-faint">
          Ask anything, @ to mention members, /swarm board to inspect
        </div>
      </div>
    </div>
  )
}

function SheetFrame({
  initialTab,
  initialMemberName = null,
  withAttention = false,
  remoteAnchor = false,
  height = 640
}: {
  initialTab: SwarmBoardTab
  initialMemberName?: string | null
  withAttention?: boolean
  remoteAnchor?: boolean
  height?: number
}): React.JSX.Element {
  const state = createSeededSwarmState({ withAttention, remoteAnchor })
  return (
    <div
      data-native-chat-root="true"
      className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} relative flex flex-col overflow-hidden`}
      style={{ ...nativeChatAppearanceStyle({}), height }}
    >
      <div className="flex flex-1 flex-col justify-end p-4 text-sm text-chat-foreground-faint">
        <div className="mx-auto w-full max-w-(--chat-content-max-width) rounded-lg border border-chat-composer-border bg-chat-composer-surface p-3">
          Coordinator conversation background
        </div>
      </div>
      <SwarmBoardSheet
        open
        onClose={() => {}}
        target={FIXTURE_TARGET}
        state={state}
        initialTab={initialTab}
        initialMemberName={initialMemberName}
        onInsertMention={() => {}}
        onOpenWorkspacePath={() => {}}
      />
    </div>
  )
}

export const stripCollapsed = defineFixture({
  width: 680,
  render: () => <StripFrame />
})

export const stripAttention = defineFixture({
  width: 680,
  render: () => <StripFrame withAttention />
})

export const boardOverview = defineFixture({
  width: 720,
  render: () => <SheetFrame initialTab="overview" withAttention />
})

export const boardFeed = defineFixture({
  width: 720,
  render: () => <SheetFrame initialTab="board" />
})

export const boardMembers = defineFixture({
  width: 720,
  render: () => <SheetFrame initialTab="members" withAttention />
})

export const boardGraph = defineFixture({
  width: 720,
  render: () => <SheetFrame initialTab="graph" />
})

export const memberTranscript = defineFixture({
  width: 720,
  render: () => <SheetFrame initialTab="members" initialMemberName="api-profiler" />
})

export const mobileBoardFeed = defineFixture({
  width: 390,
  render: () => <SheetFrame initialTab="board" height={680} />
})
