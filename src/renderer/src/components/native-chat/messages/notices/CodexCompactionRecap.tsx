import { createContext, useContext, useMemo, useSyncExternalStore } from 'react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useNativeChatDisclosure } from '../disclosure/native-chat-disclosure-store'
import { MessageCircleQuestion, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import type { NativeChatStructuredComposerTransport } from '../../composer/submit/native-chat-structured-composer-transport'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  type CodexRecapSource,
  latestCodexCompactionId,
  readCodexRecap,
  requestCodexRecap,
  subscribeToCodexRecaps
} from '#shared/native-chat/transcript/notices/codex-compaction-recap'

export const CodexCompactionRecapContext = createContext<CodexRecapSource | null>(null)

export function useCodexCompactionRecap(
  session: NativeChatLiveSession,
  target: RuntimeClientTarget,
  transport?: NativeChatStructuredComposerTransport
): CodexRecapSource | null {
  const uiLocale = useIntlLocale()
  const { sessionId, agent, messages, conversationKey } = session
  const available =
    session.status === 'ready' &&
    session.readCurrent &&
    !session.returnToLive &&
    transport?.sessionId === sessionId &&
    !transport?.sessionPending &&
    !transport?.sendBlockedReason &&
    !transport?.sendOut &&
    !transport?.harnessSwitch?.pendingSwitch &&
    !transport?.harnessSwitch?.switching
  const messageId = useMemo(
    () => (agent === 'codex' && available ? latestCodexCompactionId(messages) : null),
    [agent, available, messages]
  )
  return useMemo(() => {
    if (!sessionId || agent !== 'codex') {
      return null
    }
    return {
      scope: JSON.stringify([target, sessionId, conversationKey, uiLocale]),
      messageId,
      request: (itemId, locale) =>
        callStructuredAgentSession(target, 'agentSession.compactionRecap', {
          sessionId,
          itemId,
          locale
        })
    }
  }, [sessionId, agent, target, conversationKey, messageId, uiLocale])
}

export function CodexCompactionRecap({
  messageId,
  children
}: {
  messageId?: string
  children: React.JSX.Element
}): React.JSX.Element {
  const source = useContext(CodexCompactionRecapContext)
  const state = useSyncExternalStore(subscribeToCodexRecaps, () =>
    readCodexRecap(source, messageId)
  )
  const { open, setOpen } = useNativeChatDisclosure(
    messageId ? `codex-recap:${messageId}` : undefined,
    false
  )
  if (!source || !messageId || (messageId !== source.messageId && !state)) {
    return children
  }
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger variant="chat" className="w-full items-center justify-center">
        <ChevronRight aria-hidden className="size-3 shrink-0 group-data-[state=open]:rotate-90" />
        {children}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-1 rounded-lg border border-border px-3 py-2.5 text-sm text-chat-foreground">
          <RecapBody source={source} messageId={messageId} state={state} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

function RecapBody({
  source,
  messageId,
  state
}: {
  source: CodexRecapSource
  messageId: string
  state: ReturnType<typeof readCodexRecap>
}) {
  const t = useTranslate()
  const locale = useIntlLocale()
  if (state?.status === 'ready') {
    return (
      <div className="space-y-1.5" aria-live="polite">
        <div className="text-xs font-medium">
          {t('components.native-chat.notices.recapTitle', 'Codex reconstruction')}
        </div>
        <div className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words select-text scrollbar-sleek">
          {state.text}
        </div>
      </div>
    )
  }
  if (state?.status === 'loading') {
    return (
      <div role="status" className="text-xs text-chat-foreground-faint">
        {t('components.native-chat.notices.recapLoading', 'Codex is reconstructing the context…')}
      </div>
    )
  }
  if (source.messageId !== messageId) {
    return state?.status === 'failed' ? (
      <span role="status" className="text-xs text-chat-foreground-faint">
        {t('components.native-chat.notices.recapFailed', 'Could not generate the recap.')}
      </span>
    ) : null
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <Button
        variant="outline"
        size="sm"
        onClick={() => void requestCodexRecap(source, messageId, locale)}
      >
        <MessageCircleQuestion aria-hidden />
        {state?.status === 'failed'
          ? t('components.native-chat.notices.recapRetry', 'Try again')
          : t('components.native-chat.notices.askCodexRecap', 'See what Codex remembers')}
      </Button>
      <span className="text-xs text-chat-foreground-faint">
        {state?.status === 'failed'
          ? t('components.native-chat.notices.recapFailed', 'Could not generate the recap.')
          : t(
              'components.native-chat.notices.recapHint',
              'Uses one model request to reconstruct the current context, including later messages.'
            )}
      </span>
    </div>
  )
}
