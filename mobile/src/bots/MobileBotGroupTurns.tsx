import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { folderWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session/journal/agent-session-journal-types'
import { useMobileNativeChatVisualRenderer } from '../session/native-chat/visual/MobileNativeChatVisual'
import { MobileNativeChatVisualContext } from '../session/native-chat/visual/mobile-native-chat-visual-context'
import { MobileNativeChatItemSourceContext } from '../session/native-chat/transcript/projection/mobile-native-chat-item-read'
import { useMobileNativeChatMessageDetail } from '../session/native-chat/transcript/projection/use-mobile-native-chat-message-detail'
import { MobileNativeChatRowOverlaysHost } from '../session/native-chat/transcript/message-actions/MobileNativeChatRowOverlaysHost'
import { Reply, Square } from 'lucide-react-native'
import { foldMobileNativeChatMessages } from '../session/native-chat/transcript/projection/mobile-native-chat-render-data'
import {
  createBotGroupJournalIndexer,
  type indexBotGroupJournal,
  type BotGroupMessage,
  type BotGroupTurn,
  withBotGroupTurnAnswer
} from '../../../src/shared/bots/bot-group'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { groupStylesSheet } from './mobile-bot-group-styles'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import { useMobileStructuredAgentSession } from '../session/native-chat/agent-session/use-mobile-structured-agent-session'
import type { StructuredAgentSessionHostSupport } from '../session/native-chat/agent-session/mobile-structured-agent-session-host-support'
import type { StructuredMobileSession } from '../session/native-chat/agent-session/mobile-structured-agent-session-contract'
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
import { isAgentSessionReplyBoundary } from '../../../src/shared/agent-session/journal/agent-session-reply-boundary'
import { isTaskListControlFrameMessage } from '../../../src/shared/native-chat/input/task-lists/native-chat-task-list-frames'
import { createStructuredQuestionProjection } from '../../../src/shared/native-chat/transcript/messages/structured-agent-question-projection'
import { nativeChatUndrawnQuietAnswers } from '../../../src/shared/native-chat/transcript/turns/native-chat-quiet-turns'
import { nativeChatAutomationTurnKeys } from '../../../src/shared/native-chat/transcript/turns/native-chat-automation-turns'
import { nativeChatActingTurnKeys } from '../../../src/shared/native-chat/transcript/turns/native-chat-acting-turns'
import { projectStructuredAgentStartItem } from '../../../src/shared/native-chat/transcript/messages/structured-agent-start-projection'
import { botCodedText } from '../../../src/shared/bots/bot-failure-copy'
import { isQuietBotGroupWake } from '../../../src/shared/bots/bot-group-quiet-wake'
import { MobileBotGroupPeerRequestLine } from './MobileBotGroupPeerRequestLine'
import {
  deriveMobileBotGroupTurnHeader,
  deriveMobileBotGroupTurnNoReply,
  useMobileBotGroupTurnRows
} from './use-mobile-bot-group-turn-rows'
import { useThemedStyles } from '../theme/themed-styles'
import {
  createMobileBotGroupPagingRetry,
  loadEarlierMobileBotGroupOperation,
  botGroupPagingRequest
} from './mobile-bot-group-earlier-operations'

const NO_ITEMS: AgentJournalRenderItem[] = []

export type MobileBotGroupSession = StructuredMobileSession & {
  groupTurnItems: ReturnType<typeof indexBotGroupJournal>
}

export function useMobileBotGroupSessions() {
  const [sessions, setSessions] = useState<ReadonlyMap<string, MobileBotGroupSession>>(new Map())
  const report = useCallback(
    (id: string, session: MobileBotGroupSession | null) =>
      setSessions((previous) => {
        const next = new Map(previous)
        if (session) {
          next.set(id, session)
        } else {
          next.delete(id)
        }
        return next
      }),
    []
  )
  return { sessions, report }
}
const transcript = createStructuredQuestionProjection(projectStructuredAgentStartItem)

export const MobileBotGroupReader = memo(function Reader({
  turn,
  client,
  pairedHostClient = client,
  sourceIdentity: scope,
  support,
  report,
  onError,
  visible,
  connected
}: {
  turn: Pick<BotGroupTurn, 'sessionId' | 'agent'> & { operationIds: readonly string[] }
  client: RpcClient
  pairedHostClient?: RpcClient
  sourceIdentity?: string
  support: StructuredAgentSessionHostSupport
  visible: boolean
  connected: boolean
  report: (id: string, session: MobileBotGroupSession | null) => void
  onError: (message: string) => void
}) {
  const { sessionId, operationIds: ids } = turn
  const session = useMobileStructuredAgentSession({
    client,
    pairedHostClient,
    sourceIdentity: scope,
    sessionId,
    agent: turn.agent,
    enabled: visible,
    connected,
    hostSupport: support,
    onSendError: onError
  })
  const indexJournal = useMemo(() => createBotGroupJournalIndexer(), [])
  const groupTurnItems = useMemo(
    () => indexJournal(session.journal, ids),
    [indexJournal, session.journal.items, session.journal.submissions, ids]
  )
  const { hasMore, olderPages: phase, loadEarlier: load, status, savedAt } = session.session
  const { olderPagesGeneration: generation } = session
  const paging = useRef(createMobileBotGroupPagingRetry())
  const head = session.journal.items[0]?.sequence
  const epoch = session.journal.epoch
  const { admitted, missingKey } = botGroupPagingRequest(ids, groupTurnItems, session.queued.holds)
  const canPage = visible && connected && status === 'ready' && savedAt === null && hasMore
  useEffect(
    () =>
      loadEarlierMobileBotGroupOperation({
        client,
        sessionId,
        admitted,
        missingKey,
        beforeSequence: head,
        epoch,
        enabled: canPage,
        sourceIdentity: scope,
        phase,
        olderPagesGeneration: generation,
        retry: paging.current,
        loadEarlier: load
      }),
    [client, scope, sessionId, head, epoch, canPage, load, admitted, missingKey, phase, generation]
  )
  const view = useMemo(() => ({ ...session, groupTurnItems }), [session, groupTurnItems])
  useEffect(() => report(turn.sessionId, view), [turn.sessionId, view, report])
  useEffect(() => () => report(turn.sessionId, null), [turn.sessionId, report])
  return null
})

export function MobileBotGroupTurn({
  groupId,
  threadId,
  turn,
  line,
  detached,
  session,
  fontScale,
  onStop,
  onReply,
  client,
  visible = true,
  folderId
}: {
  groupId?: string
  threadId?: string
  turn: BotGroupTurn
  line?: BotGroupMessage
  detached?: true
  client: RpcClient
  visible?: boolean
  folderId?: string
  session?: {
    groupTurnItems: MobileBotGroupSession['groupTurnItems']
    queued: Pick<MobileBotGroupSession['queued'], 'holds'>
  }
  fontScale: number
  onStop: () => void
  onReply: () => void
}) {
  const styles = useThemedStyles(groupStylesSheet)
  const messageStyles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const journalItems = useMemo(
    () =>
      turn.frozenItems ??
      (session ? session.groupTurnItems(turn.operationId, turn.workerDispatchIds) : NO_ITEMS),
    [turn.frozenItems, session?.groupTurnItems, turn.operationId, turn.workerDispatchIds]
  )
  const { items, expanded, toggleExpanded } = useMobileBotGroupTurnRows({
    client,
    groupId,
    threadId,
    operationId: turn.operationId,
    hasFrozenItems: turn.frozenItems !== undefined,
    journalItems,
    visible
  })
  const canHide = Boolean(line || detached)
  const quiet = useMemo(
    () => canHide && isQuietBotGroupWake(turn, items, detached),
    [canHide, turn, items, detached]
  )
  const lifecycle = items.find((item) => item.body.kind === 'turn')?.body
  const clock = lifecycle?.kind === 'turn' ? lifecycle : null
  const queued = session?.queued.holds(turn.operationId)
  const header = deriveMobileBotGroupTurnHeader({ turn, clock, queued, t })
  const { working, settled } = header
  const source = useMemo(() => ({ client, sessionId: turn.sessionId }), [client, turn.sessionId])
  const rawMessages = useMemo(
    () => transcript.messages(items).filter((message) => message.role !== 'user'),
    [items]
  )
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
  const identity = useMemo(
    () => ({
      name: turn.botName,
      avatar: mobileBotAvatarSource({
        id: turn.botId,
        name: turn.botName,
        avatar: turn.avatar,
        avatarColor: turn.avatarColor,
        avatarOutfit: turn.avatarOutfit
      }),
      showName: true
    }),
    [turn.botId, turn.botName, turn.avatar, turn.avatarColor, turn.avatarOutfit]
  )
  const undrawn = useMemo(() => {
    const turnKeys = messages.map(() => turn.operationId)
    return nativeChatUndrawnQuietAnswers(messages, turnKeys, {
      automationTurns: nativeChatAutomationTurnKeys(messages, turnKeys),
      actingTurns: nativeChatActingTurnKeys(messages, turnKeys),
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
        expandedTurnKeys: new Set(expanded ? [turn.operationId] : [])
      }),
    [messages, turn.operationId, settled, expanded]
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
        { operationId: turn.operationId, answer: turn.answer, reply: turn.reply },
        messages
      ),
    [messages, fold, undrawn, turn.operationId, turn.answer, turn.reply]
  )
  const noReplyLabel = deriveMobileBotGroupTurnNoReply({
    turn,
    clock,
    shownCount: shown.length,
    t
  })
  const canExpand =
    fold.foldableTurnKeys.has(turn.operationId) ||
    ((header.hasSavedStatus || turn.revoked) && Boolean(groupId) && turn.frozenItems === undefined)
  if (quiet) {
    return null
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
            <View style={styles.turn}>
              <MobileNativeChatTurnStatus
                pendingLabel={header.pendingLabel}
                startedAt={clock?.startedAt ?? null}
                workedSeconds={header.workedSeconds}
                verdict={header.verdict}
                expanded={expanded}
                fontScale={fontScale}
                onToggleExpanded={canExpand ? toggleExpanded : undefined}
                trailing={
                  !settled && !turn.revoked && !turn.error ? (
                    // The chat's Stop glyph, in the time line's 24pt box.
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('bots.groups.stopValue', 'Stop {{value0}}', {
                        value0: turn.botName
                      })}
                      hitSlop={10}
                      onPress={onStop}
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
              {turn.error ? (
                <Text
                  style={[
                    styles.notice,
                    styles.turnNotice,
                    scaledType(typography.metaSize, fontScale, 4)
                  ]}
                >
                  {botCodedText(turn.error, turn.failure, t)}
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
              {!working && (settled || turn.error || shown.length > 0) ? (
                <View
                  style={[
                    messageStyles.meta,
                    styles.turnMeta,
                    shown.length > 0 && styles.turnMetaUnderRow
                  ]}
                >
                  <MobileNativeChatMessageTime
                    timestamp={
                      messages.findLast((message) => message.timestamp)?.timestamp ??
                      (clock?.state === 'completed' ? clock.completedAt : null)
                    }
                    fontScale={fontScale}
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('bots.groups.replyToValue', 'Reply to {{value0}}', {
                      value0: turn.botName
                    })}
                    hitSlop={10}
                    onPress={onReply}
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
}
