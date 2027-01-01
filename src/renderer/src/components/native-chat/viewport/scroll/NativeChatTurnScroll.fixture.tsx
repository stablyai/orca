import { useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store'
import { defineFixture } from '@/component-fixtures/component-fixture'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { NativeChatTurnActivity } from '#shared/native-chat/transcript/turns/native-chat-turn-activity'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '../../appearance/native-chat-appearance-style'
import { NativeChatMessageList } from '../../NativeChatMessageList'

type Shown = {
  messages: NativeChatMessage[]
  isWorking: boolean
  readCurrent?: boolean
  /** Draws this subagent's rows in its sheet. */
  sheetAgentId?: string
  turnActivity?: NativeChatTurnActivity | null
}

/** Played row by row through `window.showTurn` (tests/component-fixtures/native-chat-turn-scroll.spec.ts). */
function TurnScroll(): React.JSX.Element {
  const [{ messages, isWorking, readCurrent = true, sheetAgentId, turnActivity }, setShown] =
    useState<Shown>({
      messages: [],
      isWorking: false
    })
  const [startedAt] = useState(() => Date.now())
  const nativeChatFontSize = useAppStoreKey('nativeChatFontSize')
  const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  return (
    <div
      ref={() => {
        Object.assign(window, {
          showTurn: setShown,
          setChatFontSize: (size: number) => useAppStore.setState({ nativeChatFontSize: size })
        })
      }}
      className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} flex h-[480px] flex-col`}
      style={nativeChatAppearanceStyle({ theme, windowNativeChatFontSize: nativeChatFontSize })}
    >
      <NativeChatMessageList
        session={{
          agent: 'claude',
          sessionId: 'turn-scroll',
          status: 'ready',
          readPhase: 'ready',
          readCurrent,
          hasMore: false,
          loadingEarlier: false,
          olderHistoryGeneration: 0,
          loadEarlier: async () => 'applied',
          messages
        }}
        subagentView={
          sheetAgentId === undefined
            ? undefined
            : {
                agentId: sheetAgentId,
                open: () => {},
                sheet: { titleId: 'turn-scroll-sheet', showWaiting: () => {} }
              }
        }
        isWorking={isWorking}
        turnActivity={turnActivity}
        workingStartedAt={startedAt}
        expandSignal={false}
      />
    </div>
  )
}

export const turn = defineFixture({ width: 560, render: () => <TurnScroll /> })
