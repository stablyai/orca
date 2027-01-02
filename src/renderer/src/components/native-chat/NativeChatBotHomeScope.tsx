import { useContext, useState } from 'react'
import { cn } from '@/lib/class-names'
import { BotFirstScreen } from '../bots/create/BotFirstScreen'
import { NativeChatWaitingAgentMailRows } from './queue/NativeChatWaitingAgentMailRows'
import { NativeChatWaitingAgentMailRowsContext } from './queue/NativeChatWaitingAgentMailActions'
import {
  NativeChatDisclosureContext,
  useNativeChatDisclosures
} from './messages/disclosure/native-chat-disclosure-store'
import { nativeChatFirstScreenSignIn } from '#shared/bots/create/bot-first-screen'
import {
  NativeChatBotKickoffContext,
  useNativeChatBotKickoffView,
  type NativeChatBotKickoffView
} from './native-chat-bot-kickoff-view'
import { nativeChatStructuredStopControls } from './session/structured/writes/native-chat-structured-stop-controls'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { NativeChatComposerNotice } from './composer/controls/native-chat-composer-notice'
import type { BotChatHome } from '@/lib/bots/workspaces/bot-workspace'
import type { NativeChatStructuredComposerTransport } from './composer/submit/native-chat-structured-composer-transport'

type BotHomeController = Parameters<typeof useNativeChatBotKickoffView>[1] &
  Parameters<typeof nativeChatStructuredStopControls>[0]

/** A bot Chat's kickoff view, and Stop controls that know when a new bot is first speaking. */
export function useNativeChatBotHome(
  session: { messages: readonly NativeChatMessage[]; sessionId: string | null },
  controller: BotHomeController,
  transport: NativeChatStructuredComposerTransport,
  home: BotChatHome | null,
  hostExecution: { stopping: boolean }
) {
  const kickoff = useNativeChatBotKickoffView(
    session.messages,
    controller,
    transport,
    home,
    session.sessionId
  )
  return {
    kickoff,
    /** Its setup card stands in for the transcript, and offers what setup needs. */
    setupFailed: kickoff.firstScreen?.phase === 'failed',
    /** The sign-in its failed setup waits on, which its setup card offers. */
    signInOwed: nativeChatFirstScreenSignIn(kickoff.firstScreen),
    stopControls: nativeChatStructuredStopControls(controller, hostExecution.stopping, kickoff)
  }
}

/** In a bot's Chat, until a new bot first speaks, its first screen stands in
 *  for the transcript, which stays mounted underneath and fades in once the greeting lands. */
export function NativeChatBotHomeScope({
  kickoff,
  startFailure,
  isVisible,
  children
}: {
  kickoff: NativeChatBotKickoffView | undefined
  startFailure: NativeChatComposerNotice | null
  isVisible: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const firstScreen = kickoff?.firstScreen ?? null
  const mail = useContext(NativeChatWaitingAgentMailRowsContext)
  const [shownFirstScreen, setShownFirstScreen] = useState(false)
  if (firstScreen && !shownFirstScreen) {
    setShownFirstScreen(true)
  }
  if (!kickoff) {
    return <>{children}</>
  }
  // One tree for bot and plain chats: switching chats reuses the list, so its scroller must not remount.
  return (
    <NativeChatBotKickoffContext.Provider value={kickoff}>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          className={cn(
            'flex min-h-0 flex-1 flex-col',
            firstScreen && 'invisible',
            kickoff.bot &&
              !firstScreen &&
              shownFirstScreen &&
              'duration-300 animate-in fade-in motion-reduce:animate-none'
          )}
          aria-hidden={firstScreen ? true : undefined}
        >
          {/* While setup covers the transcript, its waiting mail is drawn once, below setup. */}
          <NativeChatWaitingAgentMailRowsContext.Provider value={firstScreen ? null : mail}>
            {children}
          </NativeChatWaitingAgentMailRowsContext.Provider>
        </div>
        {firstScreen ? (
          // Setup takes the room the waiting mail leaves, so the mail never covers its controls.
          <div className="absolute inset-0 flex flex-col">
            <div className="relative min-h-0 flex-1">
              <BotFirstScreen {...{ firstScreen, startFailure, isVisible }} />
            </div>
            {mail ? <NativeChatSetupWaitingMail shown={mail.length > 0} /> : null}
          </div>
        ) : null}
      </div>
    </NativeChatBotKickoffContext.Provider>
  )
}

/** Waiting mail under bot setup, below it rather than over it. Kept while empty, so its first
 *  arrival is announced; its own open-state store, so rows scrolled away keep what was open. */
function NativeChatSetupWaitingMail({ shown }: { shown: boolean }): React.JSX.Element {
  const disclosures = useNativeChatDisclosures()
  return (
    <div
      data-native-chat-waiting-mail-scroll
      className={cn(
        'mx-auto flex w-full max-w-(--chat-content-max-width) shrink-0 flex-col gap-2',
        shown && 'max-h-1/2 scrollbar-sleek overflow-y-auto px-4 pt-2 pb-2'
      )}
    >
      <NativeChatDisclosureContext.Provider value={disclosures}>
        <NativeChatWaitingAgentMailRows />
      </NativeChatDisclosureContext.Provider>
    </div>
  )
}
