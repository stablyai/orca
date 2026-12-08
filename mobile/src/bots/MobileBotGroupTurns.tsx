import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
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
  botGroupOperationAdmitted,
  createBotGroupJournalIndexer,
  type indexBotGroupJournal,
  type BotGroupMessage,
  type BotGroupTurn,
  withBotGroupTurnAnswer
} from '../../../src/shared/bots/bot-group'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import { useMobileStructuredAgentSession } from '../session/native-chat/agent-session/use-mobile-structured-agent-session'
import type { StructuredAgentSessionHostSupport } from '../session/native-chat/agent-session/mobile-structured-agent-session-host-support'
import type { StructuredMobileSession } from '../session/native-chat/agent-session/mobile-structured-agent-session-contract'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { MobileNativeChatBotIdentityContext } from '../session/native-chat/mobile-native-chat-bot-identity'
import { MobileNativeChatTurnStatus } from '../session/native-chat/transcript/messages/MobileNativeChatTurnStatus'
import { MobileNativeChatMessage } from '../session/native-chat/transcript/messages/MobileNativeChatMessage'
import { MobileNativeChatMessageTime } from '../session/native-chat/transcript/messages/MobileNativeChatMessageTime'
import { scaledType } from '../session/native-chat/transcript/messages/mobile-native-chat-message-styles'
import { Icon } from '../ui/icon'
import { cn, MotionSurface, Pressable, Text, View } from '../ui/primitives'
import { pressFillStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'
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
  sourceIdentity,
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
  const session = useMobileStructuredAgentSession({
    client,
    pairedHostClient,
    sourceIdentity,
    sessionId: turn.sessionId,
    agent: turn.agent,
    enabled: visible,
    connected,
    hostSupport: support,
    onSendError: onError
  })
  const indexJournal = useMemo(() => createBotGroupJournalIndexer(), [])
  const groupTurnItems = useMemo(
    () => indexJournal(session.journal, turn.operationIds),
    [indexJournal, session.journal.items, session.journal.submissions, turn.operationIds]
  )
  const { hasMore, loadingEarlier, loadEarlier, status } = session.session
  useEffect(() => {
    if (
      visible &&
      connected &&
      status === 'ready' &&
      hasMore &&
      !loadingEarlier &&
      // Page only for a turn the session admitted; queued or refused ones have no older rows to find.
      turn.operationIds.some(
        (id) => groupTurnItems(id).length === 0 && botGroupOperationAdmitted(session.journal, id)
      )
    ) {
      void loadEarlier()
    }
  }, [
    visible,
    connected,
    status,
    hasMore,
    loadingEarlier,
    loadEarlier,
    turn.operationIds,
    groupTurnItems,
    session.journal
  ])
  const view = useMemo(() => ({ ...session, groupTurnItems }), [session, groupTurnItems])
  useEffect(() => {
    report(turn.sessionId, view)
  }, [turn.sessionId, view, report])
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
  const colors = useUiColors()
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
    (header.hasSavedStatus && Boolean(groupId) && turn.frozenItems === undefined)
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
            <View className="py-3">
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
                    <TurnMetaButton
                      accessibilityLabel={t('bots.groups.stopValue', 'Stop {{value0}}', {
                        value0: turn.botName
                      })}
                      onPress={onStop}
                    >
                      <Square
                        size={16}
                        color={colors.mutedForeground}
                        fill={colors.mutedForeground}
                        strokeWidth={1.5}
                      />
                    </TurnMetaButton>
                  ) : undefined
                }
              />
              {/* A turn that failed says why; one with no error that ended silent says so. */}
              {turn.error || noReplyLabel ? (
                <Text
                  className="px-4 py-2 text-muted-foreground"
                  // Paper's caption (12/16), grown with the transcript's pinch zoom.
                  style={scaledType(12, fontScale, 4)}
                >
                  {turn.error ? botCodedText(turn.error, turn.failure, t) : noReplyLabel}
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
                // A chat row's time line; under a reply it sits in the row's own bottom padding.
                <View
                  className={cn(
                    'flex-row items-center gap-1.5 px-4 pb-2',
                    shown.length > 0 && '-mt-2'
                  )}
                >
                  <MobileNativeChatMessageTime
                    timestamp={
                      messages.findLast((message) => message.timestamp)?.timestamp ??
                      (clock?.state === 'completed' ? clock.completedAt : null)
                    }
                    fontScale={fontScale}
                  />
                  <TurnMetaButton
                    accessibilityLabel={t('bots.groups.replyToValue', 'Reply to {{value0}}', {
                      value0: turn.botName
                    })}
                    onPress={onReply}
                  >
                    <Icon icon={Reply} size={16} color={colors.mutedForeground} />
                  </TurnMetaButton>
                </View>
              ) : null}
            </View>
          </MobileNativeChatBotIdentityContext.Provider>
        </MobileNativeChatItemSourceContext.Provider>
      </MobileNativeChatVisualContext.Provider>
    </MobileNativeChatRowOverlaysHost>
  )
}

// A glyph in the time line's 24 pt box, as the chat's copy button; its glyph lines up with the text.
function TurnMetaButton({
  accessibilityLabel,
  onPress,
  children
}: {
  accessibilityLabel: string
  onPress: () => void
  children: ReactNode
}) {
  const colors = useUiColors()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      hitSlop={10}
      onPress={onPress}
      className="-ml-1"
    >
      {({ pressed }) => (
        <MotionSurface
          className="size-6 items-center justify-center rounded-md"
          style={pressFillStyle(pressed, colors.fillPressed)}
        >
          {children}
        </MotionSurface>
      )}
    </Pressable>
  )
}
