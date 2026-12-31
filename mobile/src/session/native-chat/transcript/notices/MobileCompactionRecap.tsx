import { scaledType } from '../messages/mobile-native-chat-message-styles'
import { useContext, useMemo, useSyncExternalStore } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useMobileNativeChatDisclosure } from '../viewport/mobile-native-chat-disclosure-store'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { ChevronDown, ChevronRight, MessageCircleQuestion } from 'lucide-react-native'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { mobileNativeChatNoticeStylesSheet } from './mobile-native-chat-notice-styles'
import { MobileNativeChatNoticeContext } from './mobile-native-chat-notice-context'
import { MobileNativeChatNoticePill } from './MobileNativeChatNoticePill'
import type { MobileNativeChatController } from '../../mobile-native-chat-controller-contract'
import { callAgentSession } from '../../agent-session/mobile-structured-agent-session-rpc'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import {
  type CodexRecapSource,
  latestCodexCompactionId,
  readCodexRecap,
  requestCodexRecap,
  subscribeToCodexRecaps
} from '#shared/native-chat/transcript/notices/codex-compaction-recap'

export function useMobileCompactionRecap(
  controller: MobileNativeChatController,
  blocked: boolean
): CodexRecapSource | null {
  const uiLocale = useMobileUiLocale()
  const {
    nativeChatSession: session,
    nativeChatVisualSource: source,
    nativeChatAgent: agent,
    chatComposerScopeKey
  } = controller
  const ready =
    !blocked &&
    !controller.nativeChatTurnActive &&
    !controller.chatPending.length &&
    !controller.nativeChatPermission &&
    !controller.nativeChatQuestion &&
    !session.clearing &&
    !session.transcriptLoading &&
    session.status === 'ready' &&
    !session.itemNavigation
  return useMemo(() => {
    if (!source || agent !== 'codex') {
      return null
    }
    const { client, sessionId } = source
    return {
      scope: JSON.stringify([chatComposerScopeKey, sessionId, uiLocale]),
      messageId: ready ? latestCodexCompactionId(session.messages) : null,
      request: (itemId, locale) =>
        callAgentSession(
          client,
          'agentSession.compactionRecap',
          { sessionId, itemId, locale },
          100_000,
          { failWhenDisconnected: true }
        )
    }
  }, [ready, source, agent, chatComposerScopeKey, session.messages, uiLocale])
}

export function MobileCompactionRecap({
  fontScale,
  messageId,
  children
}: {
  fontScale: number
  messageId?: string
  children: React.JSX.Element
}): React.JSX.Element {
  const { recap } = useContext(MobileNativeChatNoticeContext)
  const colors = useMobileColors()

  const styles = useThemedStyles(mobileNativeChatNoticeStylesSheet)
  const state = useSyncExternalStore(subscribeToCodexRecaps, () => readCodexRecap(recap, messageId))
  const [open, setOpen] = useMobileNativeChatDisclosure(
    messageId ? 'codex-recap:' + messageId : undefined,
    false
  )
  const Arrow = open ? ChevronDown : ChevronRight
  if (!recap || !messageId || (messageId !== recap.messageId && !state)) {
    return children
  }
  return (
    <View>
      <Pressable
        style={{ flexDirection: 'row', alignItems: 'center' }}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
      >
        <Arrow size={14} color={colors.textMuted} />
        <View style={{ flex: 1 }}>{children}</View>
      </Pressable>
      {open && (
        <View style={styles.card}>
          <RecapBody fontScale={fontScale} source={recap} messageId={messageId} state={state} />
        </View>
      )}
    </View>
  )
}

function RecapBody({
  fontScale,
  source: recap,
  messageId,
  state
}: {
  fontScale: number
  source: CodexRecapSource
  messageId: string
  state: ReturnType<typeof readCodexRecap>
}) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const colors = useMobileColors()
  const styles = useThemedStyles(mobileNativeChatNoticeStylesSheet)
  if (state?.status === 'ready') {
    return (
      <>
        <Text style={[styles.planTitle, scaledType(14, fontScale)]}>
          {t('chat.notice.recapTitle', 'Codex reconstruction')}
        </Text>
        <Text
          style={[{ color: colors.textPrimary }, scaledType(14, fontScale)]}
          selectable={INLINE_TEXT_SELECTION}
        >
          {state.text}
        </Text>
      </>
    )
  }
  if (state?.status === 'loading') {
    return (
      <Text
        style={[{ color: colors.textMuted }, scaledType(13, fontScale)]}
        accessibilityLiveRegion="polite"
      >
        {t('chat.notice.recapLoading', 'Codex is reconstructing the context…')}
      </Text>
    )
  }
  if (recap.messageId !== messageId) {
    return state?.status === 'failed' ? (
      <Text style={[{ color: colors.textMuted }, scaledType(13, fontScale)]}>
        {t('chat.notice.recapFailed', 'Could not generate the recap.')}
      </Text>
    ) : null
  }
  const hint =
    state?.status === 'failed'
      ? t('chat.notice.recapFailed', 'Could not generate the recap.')
      : t(
          'chat.notice.recapHint',
          'Uses one model request to reconstruct the current context, including later messages.'
        )
  return (
    <>
      <MobileNativeChatNoticePill
        label={
          state?.status === 'failed'
            ? t('chat.notice.recapRetry', 'Try again')
            : t('chat.notice.askCodexRecap', 'See what Codex remembers')
        }
        Icon={MessageCircleQuestion}
        accessibilityHint={hint}
        onPress={() => void requestCodexRecap(recap, messageId, locale)}
      />
      <Text style={[{ color: colors.textMuted }, scaledType(13, fontScale)]}>{hint}</Text>
    </>
  )
}
