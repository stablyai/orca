import { useEffect } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { NativeChatNoticeRow } from '../native-chat/messages/notices/NativeChatNoticeRow'
import { NativeChatUserBubble } from '../native-chat/messages/rows/NativeChatUserBubble'
import { Toaster } from '../ui/sonner'
import { useConfirmBotHomeAgentSwitch } from './bot-home-agent-switch-confirm'
import { BotChatSwitchScopeContext, showChatOnlySwitchToast } from './bot-chat-switch'

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const SCOPE = { botName: 'Bot Builder', defaultAgent: 'antigravity' }

function Transcript({ divider }: { divider?: boolean }): React.JSX.Element {
  return (
    <div className="native-chat-appearance flex min-h-[868px] flex-col gap-5 bg-chat-pane px-6 py-5 text-chat-foreground">
      <div className="flex flex-col items-end">
        <NativeChatUserBubble>
          Can you check why the composer e2e flaked on CI last night?
        </NativeChatUserBubble>
      </div>
      <p className="text-sm">
        The Slack thread mock answers before the session is ready, so the first message lands in an
        empty chat. I pushed a draft fix that waits for the session’s first heartbeat.
      </p>
      {divider ? (
        <NativeChatNoticeRow
          block={{
            type: 'text',
            text: 'Switched from Antigravity to Claude Code',
            presentation: AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
            harnessSwitch: { fromAgent: 'antigravity', toAgent: 'claude' }
          }}
        />
      ) : null}
      <div className="flex flex-col items-end">
        <NativeChatUserBubble>
          Nice. Let’s have a different agent do the review pass.
        </NativeChatUserBubble>
      </div>
    </div>
  )
}

/** The owner's Home Chat, right after Claude was picked in the composer. */
function HomeChatAsks(): React.JSX.Element {
  const confirm = useConfirmBotHomeAgentSwitch()
  useEffect(() => {
    void confirm('Bot Builder', 'claude', 'Opus 5.5')
  }, [confirm])
  return <Transcript />
}

export const homeChatConfirm = defineFixture({
  width: 1280,
  store: { settings: getDefaultSettings('/Users/test') },
  interact: async () => {
    for (let tries = 0; tries < 60 && !document.querySelector('[role="dialog"]'); tries++) {
      await pause(50)
    }
  },
  render: () => (
    <ConfirmationDialogProvider>
      <HomeChatAsks />
    </ConfirmationDialogProvider>
  )
})

/** A side chat, right after it switched to Claude: its divider and the notice that the default stayed. */
export const sideChatSwitched = defineFixture({
  width: 1280,
  interact: async () => {
    showChatOnlySwitchToast({ botId: 'bot-builder', hostId: 'local', ...SCOPE }, 'claude')
    for (let tries = 0; tries < 60 && !document.querySelector('[data-sonner-toast]'); tries++) {
      await pause(50)
    }
    const divider = document.querySelector('[data-native-chat-harness-switched]')
    for (const type of ['pointerenter', 'pointermove']) {
      divider?.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' }))
    }
    await pause(900)
  },
  render: () => (
    <BotChatSwitchScopeContext.Provider value={SCOPE}>
      <Transcript divider />
      <Toaster closeButton toastOptions={{ className: 'font-sans text-sm' }} />
    </BotChatSwitchScopeContext.Provider>
  )
})
