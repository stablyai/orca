import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import {
  normalizeSyntaxColorScheme,
  SyntaxColorSchemeContext
} from '@/lib/syntax-highlighting/syntax-color-scheme'
import { NATIVE_CHAT_APPEARANCE_ROOT_CLASS } from '@/components/native-chat/appearance/native-chat-appearance-style'
import { useNativeChatStoreAppearanceStyle } from '@/components/native-chat/appearance/use-native-chat-store-appearance-style'
import { useNativeChatContextClearFloor } from '@/components/native-chat/conversation/projection/use-native-chat-context-clear-floor'
import {
  NativeChatHostClockOffsetContext,
  useNativeChatHostClockOffset
} from '@/components/native-chat/conversation/turns/native-chat-host-clock-context'
import { NativeChatLoadingCue } from '@/components/native-chat/host-access/NativeChatLoadingCue'
import { structuredAgentSessionReadFailureNotice } from '@/components/native-chat/messages/notices/structured-agent-session-read-failure-notice'
import { NativeChatMessageList } from '@/components/native-chat/NativeChatMessageList'
import { useStructuredAgentSessionRead } from '@/components/native-chat/session/structured/read/use-structured-agent-session-read'
import { useStructuredAgentSessionTransportState } from '@/components/native-chat/session/structured/use-structured-agent-session-transport-state'
import type { NativeChatLiveSession } from '@/components/native-chat/session/terminal/read/native-chat-live-session-contract'
import { pendingStructuredSessionPrompts } from '#shared/agent-session/view/structured-agent-session-message-projection'
import type { DashboardCard } from '#shared/agent-status/presentation/dashboard-snapshot'
import { withNativeChatCutTurnNotices } from '#shared/native-chat/transcript/turns/native-chat-cut-turn-notice'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { createReadOnlyChatProjection } from './read-only-chat-projection'

const NONE: never[] = []

/** A chat's conversation with nothing to act on it: reading it never starts, answers or marks it. */
export default function AgentChatPreview({
  sessionId,
  target,
  worktreeId,
  agent,
  lastMessages
}: {
  sessionId: string
  target: RuntimeClientTarget
  worktreeId: string
  agent: DashboardCard['agentType']
  /** What the card already holds, for when the conversation can't be read. */
  lastMessages: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const read = useStructuredAgentSessionRead({
    sessionId,
    target,
    isViewed: false,
    showsReplyText: true
  })
  const { state } = read
  const live = useStructuredAgentSessionTransportState(state, true, agent)
  const hostClockOffsetMs = useNativeChatHostClockOffset(
    target.kind === 'environment' ? state.hostClock : null
  )
  const isWorking = live.isWorking || live.queueSendsNext
  const contextClear = useNativeChatContextClearFloor(state.epoch, live.journalItems)
  const agentName = structuredAgentLabel(agent)
  const items = useMemo(
    () => withNativeChatCutTurnNotices(contextClear.rows, { agentName }),
    [agentName, contextClear.rows]
  )
  const project = useMemo(() => createReadOnlyChatProjection(), [])
  const messages = useMemo(
    () => project(items, NONE, live.submissions),
    [items, live.submissions, project]
  )
  const appearance = useNativeChatStoreAppearanceStyle()
  const readPhase = state.status === 'idle' ? 'loading' : state.status

  // No keepPageFrom or trimHistory: an open tab of this chat shares the read and owns its page.
  const session: NativeChatLiveSession = {
    messages,
    status: readPhase === 'ready' && isWorking ? 'working' : readPhase,
    sessionId,
    agent,
    hasMore: state.hasOlder,
    loadingEarlier: read.loadingOlder,
    olderHistoryGeneration: read.olderHistoryGeneration,
    initialHistoryAutoLoad: read.initialHistoryAutoLoad,
    loadEarlier: read.loadOlder,
    retainHistory: read.retainHistory,
    readPhase,
    readCurrent: read.readCurrent,
    catchUpFailed: read.catchUpFailed,
    conversationKey: contextClear.conversationKey
  }
  const failure =
    readPhase === 'error' ? structuredAgentSessionReadFailureNotice(state.readRefusal) : null
  const failed = failure !== null && (failure.final || messages.length === 0)
  // A page of left-out rows alone still draws the list, which reaches older history.
  const showsList = messages.length > 0 || (readPhase === 'ready' && (state.hasOlder || isWorking))
  // The system browser: Orca's own would open behind the dialog, and the pop-out has none.
  const openLink = (event: React.MouseEvent): void => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (link && event.button !== 2) {
      event.preventDefault()
      openAppHttpLink(link.getAttribute('href')?.trim() ?? '', {
        worktreeId,
        destination: 'system'
      })
    }
  }

  const scheme = appearance.colorScheme
  const syntaxColorScheme = normalizeSyntaxColorScheme(scheme)
  return (
    <div
      // Rows hide Reply under this mark, since there is no message box to reply from.
      data-native-chat-subagent-view=""
      data-native-chat-scheme={scheme}
      className={cn(
        NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
        scheme === 'dark' ? 'nc-d' : scheme === 'light' ? 'nc-l' : undefined,
        'flex h-full min-h-0 w-full flex-col select-text [container-type:size]',
        // A card's Hide turns its kind off in every chat, which a preview must not do.
        '[&_button:has(>.lucide-eye-off)]:hidden'
      )}
      style={appearance}
      onClickCapture={openLink}
      onAuxClickCapture={openLink}
    >
      <SyntaxColorSchemeContext.Provider value={syntaxColorScheme}>
        {failed ? (
          <div className="scrollbar-sleek h-full overflow-y-auto px-2.5 py-2">
            <p role="alert" className="text-xs text-muted-foreground">
              {failure.text}
            </p>
            {lastMessages}
          </div>
        ) : showsList ? (
          <NativeChatHostClockOffsetContext.Provider value={hostClockOffsetMs}>
            <NativeChatMessageList
              key={contextClear.conversationKey}
              session={session}
              journalItems={items}
              journalSubmissions={live.submissions}
              journalLatestTurn={live.latestTurn}
              journalHostWork={live.hostWork}
              subagentRoster={live.subagentRoster}
              isWorking={isWorking}
              queueSendsNext={live.queueSendsNext}
              expandSignal={false}
              workingStartedAt={live.turnTiming.workingStartedAt}
              settledTurns={live.turnTiming.settledTurns}
              awaitingInput={pendingStructuredSessionPrompts(live).length > 0 ? 'unshown' : null}
              turnActivity={live.turnActivity}
              structuredAttachments
            />
          </NativeChatHostClockOffsetContext.Provider>
        ) : readPhase === 'ready' ? (
          <p className="m-auto text-sm text-chat-foreground-faint">
            {t('bots.chats.noMessages', 'No messages yet')}
          </p>
        ) : (
          <NativeChatLoadingCue />
        )}
      </SyntaxColorSchemeContext.Provider>
    </div>
  )
}
