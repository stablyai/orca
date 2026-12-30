import { createRef } from 'react'
import { mascotAvatar } from '#shared/bot-avatar'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { NativeChatTranscriptColumn } from '@/components/native-chat/NativeChatTranscriptColumn'
import { BotGroupTurn } from './BotGroupTurn'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'

function WaitingTurn(): React.JSX.Element {
  return (
    <div data-native-chat-root className="p-4">
      <NativeChatTranscriptColumn className="py-6">
        <BotGroupTurn
          hostId="local"
          groupId="group"
          turn={{
            operationId: 'op',
            botId: 'bot-1',
            botName: 'Triage',
            avatar: mascotAvatar('F1'),
            agent: 'codex',
            sessionId: 'bot-group-member-1'
          }}
          files={null}
          roomLinks={{ onLinkClick: undefined, request: () => {}, rootRef: createRef() }}
          roomRows={new BotGroupTranscriptRows()}
          tabId="room-tab"
          isVisible
          onStop={() => {}}
          onReply={() => {}}
          scrollMessageToTop={() => {}}
        />
      </NativeChatTranscriptColumn>
    </div>
  )
}

const store = { settings: createGlobalSettingsFixture({ uiLanguage: 'en' }) }

/** A turn that has not ended shows Stop beside Reply. */
export const waiting = defineFixture({ width: 480, store, render: () => <WaitingTurn /> })

/** Hovering Stop names it. */
export const stopHovered = defineFixture({
  width: 480,
  store,
  render: () => <WaitingTurn />,
  interact: async (frame) => {
    frame
      .querySelector('[aria-label="Stop Triage"]')
      ?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
    await new Promise((resolve) => setTimeout(resolve, 900))
  }
})
