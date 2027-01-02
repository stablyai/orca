import { splitBotGroupAgentSwitch } from '../../../src/shared/bots/groups/bot-group-agent-switch-line'
import { MobileNativeChatHarnessSwitchedDivider } from '../session/native-chat/transcript/MobileNativeChatDivider'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { memo, useMemo } from 'react'
import { Pressable, Text, View } from 'react-native'
import { folderWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import { useMobileNativeChatVisualRenderer } from '../session/native-chat/visual/MobileNativeChatVisual'
import { MobileNativeChatVisualContext } from '../session/native-chat/visual/mobile-native-chat-visual-context'
import { MobileNativeChatItemSourceContext } from '../session/native-chat/transcript/projection/mobile-native-chat-item-read'
import { useMobileNativeChatMessageDetail } from '../session/native-chat/transcript/projection/use-mobile-native-chat-message-detail'
import { MobileNativeChatRowOverlaysHost } from '../session/native-chat/transcript/message-actions/MobileNativeChatRowOverlaysHost'
import { Reply, Square } from 'lucide-react-native'
import { foldMobileNativeChatMessages } from '../session/native-chat/transcript/projection/mobile-native-chat-render-data'
import {
  readBotGroupDisplayTurn,
  type BotGroupMessage,
  type BotGroupTurn,
  withBotGroupTurnAnswer
} from '../../../src/shared/bots/groups/bot-group'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { groupStylesSheet } from './mobile-bot-group-styles'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import { MobileNativeChatNoticeContext } from '../session/native-chat/transcript/notices/mobile-native-chat-notice-context'
import { useMobileTuiAgentLabel } from '../agents/use-mobile-tui-agent-label'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { MobileNativeChatBotIdentityContext } from '../session/native-chat/mobile-native-chat-bot-identity'
import { MobileNativeChatTurnStatus } from '../session/native-chat/transcript/messages/MobileNativeChatTurnStatus'
import { MobileNativeChatMessage } from '../session/native-chat/transcript/messages/MobileNativeChatMessage'
import { MobileNativeChatMessageTime } from '../session/native-chat/transcript/messages/MobileNativeChatMessageTime'
import {
  scaledType,
  stylesSheet
} from '../session/native-chat/transcript/messages/mobile-native-chat-message-styles'
import { typography } from '../theme/mobile-theme'
import {
  nativeChatTurnFold,
  nativeChatTurnFoldRow
} from '../../../src/shared/native-chat/transcript/folding/native-chat-turn-fold'
import { isNativeChatTurnStopped } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import { isAgentSessionReplyBoundary } from '../../../src/shared/agent-session/journal/agent-session-reply-boundary'
import { isTaskListControlFrameMessage } from '../../../src/shared/native-chat/input/task-lists/native-chat-task-list-frames'
import { createStructuredQuestionProjection } from '../../../src/shared/native-chat/transcript/messages/structured-agent-question-projection'
import { nativeChatUndrawnQuietAnswers } from '../../../src/shared/native-chat/transcript/turns/native-chat-quiet-turns'
import { nativeChatAutomationTurnKeys } from '../../../src/shared/native-chat/transcript/turns/native-chat-automation-turns'
import { nativeChatQuietAnswers } from '../../../src/shared/native-chat/transcript/turns/native-chat-acting-turns'
import { projectStructuredAgentStartItem } from '../../../src/shared/native-chat/transcript/messages/structured-agent-start-projection'
import { botCodedText } from '../../../src/shared/bots/core/bot-failure-copy'
import {
  botGroupLimitTurn,
  isBotGroupLimitRow
} from '../../../src/shared/bots/groups/bot-group-limit-line'
import { isQuietBotGroupWake } from '../../../src/shared/bots/groups/bot-group-quiet-wake'
import { withLatestBotGroupReconnects } from '#shared/bots/groups/bot-group-reconnects'
import {
  botGroupRefusalParts,
  botGroupTurnRefusal
} from '#shared/bots/groups/bot-group-refused-turn'
import { agentSessionFailureStatedByRow } from '#shared/agent-session/failures/agent-session-visible-failures'
import { mobileAgentSessionWriteNoticeText } from '../session/native-chat/agent-session/agent-session-write-notice-copy'
import type { MobileBotGroupSession } from './MobileBotGroupReader'
import { MobileBotGroupLimitLine } from './MobileBotGroupLimitLine'
import {
  MobileBotGroupQuotedQuestion,
  type MobileBotGroupFaces
} from './MobileBotGroupQuotedQuestion'
import type { MobileBotGroupQuestionJump } from './use-mobile-bot-group-question-jump'
import type { BotGroupQuestion } from '../../../src/shared/bots/groups/bot-group-room-order'
import { MobileBotGroupPeerRequestLine } from './MobileBotGroupPeerRequestLine'
import {
  deriveMobileBotGroupTurnHeader,
  deriveMobileBotGroupTurnNoReply,
  useMobileBotGroupTurnRows
} from './use-mobile-bot-group-turn-rows'
import { useThemedStyles } from '../theme/themed-styles'

const transcript = createStructuredQuestionProjection(projectStructuredAgentStartItem)

type MobileBotGroupTurnProps = {
  groupId?: string
  threadId?: string
  turn: BotGroupTurn
  line?: BotGroupMessage
  detached?: true
  question?: BotGroupQuestion
  faces: MobileBotGroupFaces
  jump: MobileBotGroupQuestionJump
  client: RpcClient
  hostKey?: string
  visible?: boolean
  folderId?: string
  session?: Pick<MobileBotGroupSession, 'groupTurnItems' | 'submissions' | 'startFailureFacts'> & {
    queued: Pick<MobileBotGroupSession['queued'], 'holds' | 'cards'>
  }
  fontScale: number
  onStop: (botId: string) => void
  onReply: (botId: string) => void
}

export const MobileBotGroupTurn = memo(function MobileBotGroupTurn({
  turn: savedTurn,
  session,
  ...props
}: MobileBotGroupTurnProps) {
  const readTurn = session?.groupTurnItems
  const display = useMemo(() => readBotGroupDisplayTurn(savedTurn, readTurn), [savedTurn, readTurn])
  const { operationId } = display.turn
  const queued = session?.queued.holds(operationId)
  const refused = session
    ? botGroupTurnRefusal(
        operationId,
        session.groupTurnItems.readOperation(operationId).submission,
        session.queued
      )
    : null
  return (
    <MobileBotGroupTurnBody
      {...props}
      {...display}
      queued={queued}
      refused={refused}
      refusalInComposer={
        session !== undefined &&
        agentSessionFailureStatedByRow(refused?.rejection, session.startFailureFacts)
      }
    />
  )
})

// The journal index keeps an unchanged turn's rows stable while its session streams other replies.
const MobileBotGroupTurnBody = memo(function MobileBotGroupTurnBody({
  groupId,
  threadId,
  turn,
  journalItems,
  openerKeepsTurn,
  workingElsewhere,
  line,
  detached,
  question,
  faces,
  jump,
  queued,
  refused,
  refusalInComposer,
  fontScale,
  onStop,
  onReply,
  client,
  hostKey,
  visible = true,
  folderId
}: Omit<MobileBotGroupTurnProps, 'turn' | 'session'> &
  ReturnType<typeof readBotGroupDisplayTurn> & {
    queued: boolean | undefined
    refused: MobileBotGroupSession['submissions'][number] | null
    /** The composer says why the bot could not start, so its turns only say they did not. */
    refusalInComposer: boolean
  }) {
  const styles = useThemedStyles(groupStylesSheet)
  const messageStyles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const {
    items: rowItems,
    expanded,
    toggleExpanded
  } = useMobileBotGroupTurnRows({
    client,
    groupId,
    threadId,
    operationId: turn.operationId,
    hasFrozenItems: turn.frozenItems !== undefined,
    journalItems,
    visible
  })
  const { agentSwitch, items } = useMemo(() => splitBotGroupAgentSwitch(rowItems), [rowItems])
  const canHide = Boolean(line || detached)
  const quiet = useMemo(
    () => canHide && isQuietBotGroupWake(turn, items, detached),
    [canHide, turn, items, detached]
  )
  const lifecycle = items.find((item) => item.body.kind === 'turn')?.body
  const clock = lifecycle?.kind === 'turn' ? lifecycle : null
  const header = deriveMobileBotGroupTurnHeader({
    turn,
    clock,
    queued,
    refused: refused !== null,
    t
  })
  const { working, settled, notStarted } = header
  const turnAgentName = useMobileTuiAgentLabel(turn.agent, hostKey)
  const refusalText = turn.error
    ? botCodedText(turn.error, turn.failure, t)
    : refused && !refusalInComposer
      ? mobileAgentSessionWriteNoticeText(botGroupRefusalParts(refused, turnAgentName), t)
      : null
  const stopped = isNativeChatTurnStopped(header.verdict)
  const limit = botGroupLimitTurn(items)
  const source = useMemo(() => ({ client, sessionId: turn.sessionId }), [client, turn.sessionId])
  const rawMessages = useMemo(() => {
    const shownItems = items.filter((item) => !isBotGroupLimitRow(item))
    return withLatestBotGroupReconnects(
      transcript.messages(shownItems),
      shownItems,
      turn.agent
    ).filter((message) => message.role !== 'user')
  }, [items, turn.agent])
  const fullContent = useMobileNativeChatMessageDetail(rawMessages, source)
  const messages = useMemo(
    () => foldMobileNativeChatMessages(fullContent.messages, turn.agent),
    [fullContent.messages, turn.agent]
  )
  const visuals = useMobileNativeChatVisualRenderer(source)
  const itemSource = useMemo(
    () => ({ ...source, messageDetail: fullContent.detail }),
    [source, fullContent.detail]
  )
  const imageSource = useMemo(
    () => (folderId ? { client, worktreeId: folderWorkspaceKey(folderId) } : undefined),
    [client, folderId]
  )
  const conversation = useMemo(
    () => ({ surfaceId: turn.operationId, sessionId: turn.sessionId }),
    [turn.operationId, turn.sessionId]
  )
  const notices = useMemo(
    () => ({
      hostName: null,
      ...(turn.agent ? { agent: turn.agent } : {}),
      agentName: turnAgentName,
      view: 'group' as const
    }),
    [turn.agent, turnAgentName]
  )
  const { avatar, avatarColor, avatarOutfit } = turn
  const identity = useMemo(
    () => ({
      name: turn.botName,
      avatar: mobileBotAvatarSource(
        { id: turn.botId, name: turn.botName, avatar, avatarColor, avatarOutfit },
        hostKey
      ),
      showName: true
    }),
    [turn.botId, turn.botName, avatar, avatarColor, avatarOutfit, hostKey]
  )
  const undrawn = useMemo(() => {
    const turnKeys = messages.map(() => turn.operationId)
    return nativeChatUndrawnQuietAnswers(messages, turnKeys, {
      automationTurns: nativeChatAutomationTurnKeys(messages, turnKeys),
      ...nativeChatQuietAnswers(messages, turnKeys, { botAnswers: true }),
      working: () => working
    })
  }, [messages, turn.operationId, working])
  const fold = useMemo(
    () =>
      nativeChatTurnFold({
        rows: messages.map((message) =>
          nativeChatTurnFoldRow(message, turn.operationId, undefined, true)
        ),
        settledTurnKeys: new Set(settled ? [turn.operationId] : []),
        stoppedTurnKeys: new Set(stopped ? [turn.operationId] : []),
        expandedTurnKeys: new Set(expanded ? [turn.operationId] : [])
      }),
    [messages, turn.operationId, settled, stopped, expanded]
  )
  // The saved reply and the answer a member asked for close what shows; the unfolded messages are the
  // journal, so prose that folding hid is not drawn again.
  const shown = useMemo(
    () =>
      withBotGroupTurnAnswer(
        messages.filter(
          (message, index) =>
            !fold.foldedRows.has(index) &&
            !undrawn.has(index) &&
            !isAgentSessionReplyBoundary(message) &&
            !isTaskListControlFrameMessage(message)
        ),
        {
          operationId: turn.operationId,
          answer: turn.answer,
          reply: turn.reply,
          endedAt: turn.endedAt
        },
        messages
      ),
    [messages, fold, undrawn, turn.operationId, turn.answer, turn.reply, turn.endedAt]
  )
  const noReplyLabel = deriveMobileBotGroupTurnNoReply({
    turn,
    clock,
    notStarted,
    shownCount: shown.length,
    t
  })
  const canExpand =
    fold.foldableTurnKeys.has(turn.operationId) ||
    ((header.hasSavedStatus || turn.revoked) && Boolean(groupId) && turn.frozenItems === undefined)
  if (quiet) {
    return (
      agentSwitch && (
        <MobileNativeChatHarnessSwitchedDivider look={agentSwitch} fontScale={fontScale} />
      )
    )
  }
  if (openerKeepsTurn && (!working || workingElsewhere)) {
    return line ? <MobileBotGroupPeerRequestLine message={line} fontScale={fontScale} /> : null
  }
  return (
    // Group turns keep the action sheet for every link; the phone's link setting isn't read here.
    <MobileNativeChatRowOverlaysHost
      conversation={conversation}
      imageSource={imageSource}
      linkOpenMode="ask"
    >
      <MobileNativeChatVisualContext.Provider value={visuals}>
        <MobileNativeChatItemSourceContext.Provider value={itemSource}>
          <MobileNativeChatBotIdentityContext.Provider value={identity}>
            {line ? <MobileBotGroupPeerRequestLine message={line} fontScale={fontScale} /> : null}
            {agentSwitch ? (
              <MobileNativeChatHarnessSwitchedDivider look={agentSwitch} fontScale={fontScale} />
            ) : null}
            <View
              ref={(view) => (view ? jump.drawn(turn.operationId, view) : undefined)}
              style={styles.turn}
            >
              {question ? (
                <MobileBotGroupQuotedQuestion
                  question={question}
                  faces={faces}
                  fontScale={fontScale}
                  onOpen={jump.open}
                />
              ) : null}
              <MobileNativeChatTurnStatus
                pendingLabel={header.pendingLabel}
                startedAt={clock?.startedAt ?? null}
                workedSeconds={header.workedSeconds}
                verdict={header.verdict}
                expanded={expanded}
                fontScale={fontScale}
                onToggleExpanded={canExpand ? toggleExpanded : undefined}
                trailing={
                  !settled && !turn.revoked && !notStarted ? (
                    // The chat's Stop glyph, in the time line's 24pt box.
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('bots.groups.stopValue', 'Stop {{value0}}', {
                        value0: turn.botName
                      })}
                      hitSlop={10}
                      onPress={() => onStop(turn.botId)}
                      style={({ pressed }) => [styles.metaButton, pressed && styles.metaPressed]}
                    >
                      <Square
                        size={13}
                        color={colors.textSecondary}
                        fill={colors.textSecondary}
                        strokeWidth={2.4}
                      />
                    </Pressable>
                  ) : undefined
                }
              />
              {refusalText ? (
                <Text
                  style={[
                    styles.notice,
                    styles.turnNotice,
                    scaledType(typography.metaSize, fontScale, 4)
                  ]}
                >
                  {refusalText}
                </Text>
              ) : null}
              {noReplyLabel ? (
                <Text
                  style={[
                    styles.notice,
                    styles.turnNotice,
                    scaledType(typography.metaSize, fontScale, 4)
                  ]}
                >
                  {noReplyLabel}
                </Text>
              ) : null}
              <MobileNativeChatNoticeContext.Provider value={notices}>
                {shown.map((message) => (
                  <MobileNativeChatMessage
                    key={message.id}
                    message={message}
                    fontScale={fontScale}
                    activeTurnIsWorking={working}
                    mayStillGrow={working}
                    withoutMeta
                  />
                ))}
              </MobileNativeChatNoticeContext.Provider>
              {limit ? (
                <MobileBotGroupLimitLine
                  client={client}
                  sessionId={turn.sessionId}
                  limit={limit}
                  fontScale={fontScale}
                />
              ) : null}
              {!working && (settled || notStarted || shown.length > 0) ? (
                <View
                  style={[
                    messageStyles.meta,
                    styles.turnMeta,
                    shown.length > 0 && styles.turnMetaUnderRow
                  ]}
                >
                  <MobileNativeChatMessageTime
                    timestamp={
                      shown.at(-1)?.timestamp ??
                      messages.findLast((message) => message.timestamp)?.timestamp ??
                      (clock?.state === 'completed' ? clock.completedAt : null) ??
                      turn.endedAt ??
                      null
                    }
                    fontScale={fontScale}
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('bots.groups.replyToValue', 'Reply to {{value0}}', {
                      value0: turn.botName
                    })}
                    hitSlop={10}
                    onPress={() => onReply(turn.botId)}
                    style={({ pressed }) => [styles.metaButton, pressed && styles.metaPressed]}
                  >
                    <Reply size={14} color={colors.textMuted} />
                  </Pressable>
                </View>
              ) : null}
            </View>
          </MobileNativeChatBotIdentityContext.Provider>
        </MobileNativeChatItemSourceContext.Provider>
      </MobileNativeChatVisualContext.Provider>
    </MobileNativeChatRowOverlaysHost>
  )
})
