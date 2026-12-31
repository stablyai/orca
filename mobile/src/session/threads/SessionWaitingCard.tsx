import { useEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native'
import { X } from 'lucide-react-native'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { AgentListRow } from '../../agents/agent-list-rows'
import { useAgentAge } from '../../agents/presentation/AgentRelativeTime'
import { AgentSpinner } from '../../agents/presentation/AgentSpinner'
import {
  approvalNeedsLead,
  ChatAskAnswers,
  resolveChatAsk
} from '../../bots/items/MobileBotNeedsYouAnswers'
import { NeedsYouDecisionButtons } from '../../bots/items/MobileBotNeedsYouChoices'
import type { NeedsYouAnswer } from '../../bots/items/needs-you-held-answers'
import { useWaitingChatRequest } from '../../bots/items/waiting-chat-current-request'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { PullDownMenuPanel } from '../../components/nav-bar/PullDownMenuPanel'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { RAIL_BOTTOM_GAP, type SideRailStrip } from '../../layout/side-rail-strip'
import { pressedStyle, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { sessionThreadLine, sessionThreadTitle } from './SessionThreadRow'

const WIDTH = 361
const MAX_HEIGHT = 460
const EDGE = 12
/** Its options come with a read of that thread; past this the card names the ask without them. */
const OPTIONS_WAIT_MS = 1500

/**
 * What another thread just began to wait for, on a card that rises from the strip's Threads button. A chat's
 * own approval or question is answered here through its card's code, which reads it anew first; anything else,
 * such as a terminal agent's prompt, is only named and opens its thread.
 */
export function SessionWaitingCard({
  row,
  visible,
  answer,
  client,
  strip,
  onOpen,
  onNotNow
}: {
  row: AgentListRow
  visible: boolean
  answer: NeedsYouAnswer
  /** Null where its answers can't be sent from here. */
  client: RpcClient | null
  strip: SideRailStrip
  onOpen: () => void
  onNotNow: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const window = useWindowDimensions()
  const panelRef = useRef<unknown>(null)
  const noAnchor = useRef(null)
  const age = useAgentAge(row.entry.agent.stateStartedAt)
  const sessionId = chatPaneKeySessionId(row.entry.agent.paneKey)
  const answers = sessionId === null ? null : client
  const request = useWaitingChatRequest(answers, sessionId ?? '')
  const resolved = resolveChatAsk(request, t)
  const [waited, setWaited] = useState(answers === null)
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), OPTIONS_WAIT_MS)
    return () => clearTimeout(timer)
  }, [])
  const [pageWidth, setPageWidth] = useState(0)
  const onRight = strip.side === 'right'
  const width = Math.min(WIDTH, pageWidth - EDGE)
  const thread = sessionThreadTitle(row)
  const title = !resolved
    ? sessionThreadLine(row, t)
    : approvalNeedsLead(resolved)
      ? resolved.line
      : t('chat.permission.runCommandTitle', 'Run this command?')
  return (
    <View
      pointerEvents="box-none"
      style={styles.layer}
      onLayout={({ nativeEvent }) => setPageWidth(nativeEvent.layout.width)}
    >
      {pageWidth > 0 && (resolved || waited) ? (
        <PullDownMenuPanel
          nodeRef={panelRef}
          anchorRef={noAnchor}
          visible={visible}
          placement={{
            left: onRight ? pageWidth - width : 0,
            width,
            covers: null,
            bottom: RAIL_BOTTOM_GAP,
            maxHeight: Math.min(MAX_HEIGHT, window.height - RAIL_BOTTOM_GAP - EDGE)
          }}
          align={onRight ? 'end' : 'start'}
          role={null}
        >
          <View
            style={styles.clip}
            pointerEvents={visible ? 'auto' : 'none'}
            accessibilityLiveRegion="polite"
          >
            <View style={styles.head}>
              <AgentSpinner status="waiting" largeQuestion />
              <Text style={styles.where} numberOfLines={1}>
                {[row.entry.workspaceName, age].filter(Boolean).join(' · ')}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('chat.ask.notNow', 'Not now')}
                hitSlop={12}
                onPress={onNotNow}
                style={({ pressed }) => pressed && pressedStyle}
              >
                <X size={20} color={colors.textSecondary} strokeWidth={2.4} />
              </Pressable>
            </View>
            <ScrollView style={styles.body}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('bots.needs.actionFor', '{{action}}: {{title}}', {
                  action: t('bots.needs.open', 'Open'),
                  title: thread
                })}
                onPress={onOpen}
                style={({ pressed }) => pressed && pressedStyle}
              >
                <Text style={styles.title}>{title}</Text>
              </Pressable>
              {resolved && sessionId !== null ? (
                <ChatAskAnswers
                  sessionId={sessionId}
                  request={request}
                  summaryShownInRow
                  large
                  title={thread}
                  client={answers}
                  disabled={!visible}
                  answer={answer}
                  onOpen={onOpen}
                />
              ) : (
                <NeedsYouDecisionButtons
                  large
                  title={thread}
                  disabled={!visible}
                  choices={[
                    {
                      key: 'open',
                      label: t('bots.needs.open', 'Open'),
                      role: 'primary',
                      onPress: onOpen
                    }
                  ]}
                />
              )}
            </ScrollView>
          </View>
        </PullDownMenuPanel>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Over the chat, which stays there to be read and scrolled around the card.
  layer: { position: 'absolute', inset: 0, zIndex: 2 },
  clip: { flexShrink: 1, borderRadius: radii.menu, overflow: 'hidden' },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingTop: LIST_ROW_PADDING,
    paddingBottom: spacing.sm
  },
  where: { ...type.meta, flex: 1, minWidth: 0, color: colors.textSecondary },
  body: { flexShrink: 1 },
  title: {
    ...type.rowTitle,
    fontWeight: '600',
    paddingHorizontal: LIST_ROW_PADDING,
    paddingBottom: spacing.md,
    color: colors.textPrimary
  }
}))
