import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useTranslate } from '@/i18n/use-translate'
import { memo, useCallback, useMemo } from 'react'
import { useBotGroupDisplayTurn } from './use-bot-group-display-turn'
import { useBotGroupTurnRows } from './use-bot-group-turn-rows'
import { createNativeChatMessageListProjection } from '../../native-chat/conversation/projection/native-chat-message-list-projection'
import { Reply, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { NATIVE_CHAT_ROW_LANDING_RING } from '../../native-chat/messages/rows/native-chat-row-landing-ring'
import { NativeChatWorkingStatus } from '../../native-chat/conversation/turns/NativeChatWorkingStatus'
import type { NativeChatTranscriptRowContext } from '../../native-chat/messages/rows/NativeChatTranscriptRow'
import { NativeChatTranscriptRowStack } from '../../native-chat/viewport/virtualization/NativeChatTranscriptItems'
import { desktopStructuredTranscript } from '@/runtime/native-chat/session-read/structured-agent-session-message-projection'
import { withLatestBotGroupReconnects } from '#shared/bots/groups/bot-group-reconnects'
import { createBotGroupTurnSlots } from './bot-group-turn-slots'
import {
  nativeChatSlotIndexOf,
  nativeChatSlotKeyAt
} from '../../native-chat/conversation/slots/native-chat-transcript-slot-selection'
import { nativeChatMessageIdOfItem } from '../../native-chat/conversation/slots/native-chat-item-message'
import { buildNativeChatTranscript } from '../../native-chat/conversation/slots/native-chat-transcript-slots'
import { useNativeChatSubagentView } from '../../native-chat/subagents/use-native-chat-subagent-scope'
import {
  closeNativeChatSubagentOnEscape,
  noteNativeChatSubagentParent,
  openNativeChatSubagent,
  useNativeChatOpenSubagent,
  type NativeChatSubagentView
} from '@/lib/agent-session/navigation/native-chat-open-subagent'
import { useBotAvatarLook } from '../avatars/bot-avatar-image'
import { botFallback } from '../../../../../shared/bots/avatars/bot-avatar-fallback'
import {
  botGroupSavedTurnNoReplyKind,
  botGroupSavedTurnStatus,
  botGroupTurnHasSavedEnd,
  type BotGroupTurn as Turn,
  withBotGroupTurnAnswer
} from '../../../../../shared/bots/groups/bot-group'
import { isQuietBotResult } from '#shared/bot-quiet-result'
import { nativeChatTurnDiffs } from '#shared/native-chat/tools/native-chat-turn-diffs'
import {
  botGroupRefusalParts,
  botGroupTurnRefusal
} from '#shared/bots/groups/bot-group-refused-turn'
import { agentSessionFailureStatedByRow } from '#shared/agent-session/failures/agent-session-visible-failures'
import { agentSessionWriteNoticeText } from '@/lib/agent-session/failure-text/agent-session-write-notice-text'
import { isOwnLine, type BotGroupRoomRow } from '#shared/bots/groups/bot-group-room-order'
import { BotGroupQuotedQuestion } from './BotGroupQuotedQuestion'
import type { BotGroupSession } from './BotGroupSessionReader'
import type { NativeChatTurnStatus } from '../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'

import { BotGroupTranscriptOwner, type useBotGroupFileContexts } from './BotGroupTranscriptOwner'
import {
  useNativeChatExplicitFileOpener,
  useNativeChatFileLinkClick
} from '../../native-chat/links/actions/use-native-chat-file-link-click'
import { useRecheckNativeChatFileLinksWhenSettled } from '../../native-chat/links/actions/use-native-chat-file-link-existence'
import { NativeChatLinkProviders } from '../../native-chat/links/actions/NativeChatLinkProviders'
import { useNativeChatMcpAppShown } from '../../native-chat/mcp-apps/native-chat-mcp-app-visibility'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { NativeChatBotAnswerContext } from '../../native-chat/messages/rows/native-chat-bot-answer-context'
import { NativeChatReplyBotContext } from '../../native-chat/composer/reply/native-chat-reply-context'
import type { CommentMarkdownLinkClickHandler } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { routeNativeChatHref } from '../../../../../shared/native-chat/file-access/native-chat-href-routing'
import type { BotGroupRoomLinks } from './use-bot-group-room-links'
import { useBotGroupTurnMessageLink } from './use-bot-group-message-link'
import { type BotGroupTranscriptRows, useBotGroupTranscriptRows } from './bot-group-transcript-rows'
import { botCodedText } from '../../../../../shared/bots/core/bot-failure-copy'
import { isQuietBotGroupWake } from '../../../../../shared/bots/groups/bot-group-quiet-wake'
import { botGroupNoReplyLabel } from './bot-group-no-reply-label'
import { NativeChatHarnessSwitchedRow } from '../../native-chat/messages/notices/NativeChatHarnessSwitchedRow'
import { BotGroupLimitLine } from './BotGroupLimitLine'
import { BotGroupPeerRequestLine } from './BotGroupPeerRequestLine'
const noItems: never[] = []

type BotGroupTurnProps = {
  /** The group's host, which runs its members. */
  hostId: ExecutionHostId
  groupId?: string
  threadId?: string
  turn: Turn
  /** The member's own line, with nobody's post above its turn, so a quiet end draws nothing. */
  line?: BotGroupRoomRow
  files: ReturnType<typeof useBotGroupFileContexts> extends Map<string, infer Context>
    ? Context | null
    : never
  roomLinks: BotGroupRoomLinks
  roomRows: BotGroupTranscriptRows
  tabId: string
  isVisible: boolean
  onStop: (botId: string) => void
  onReply: (botId: string) => void
  scrollMessageToTop: (element: HTMLElement) => void
}

export const BotGroupTurn = memo(function BotGroupTurn({
  turn: savedTurn,
  session,
  ...props
}: BotGroupTurnProps & { session?: BotGroupSession }) {
  const readTurn = session?.groupTurnItems
  const display = useBotGroupDisplayTurn(savedTurn, session)
  const { operationId } = display.turn
  const queued = session?.queuedMessages.holds(operationId)
  const submission = readTurn?.readOperation(operationId).submission
  const refused = session
    ? botGroupTurnRefusal(operationId, submission, session.queuedMessages)
    : null
  return (
    <BotGroupTurnContent
      {...props}
      {...display}
      submissions={session?.submissions ?? noItems}
      submission={submission}
      queued={queued}
      refused={refused}
      refusalInComposer={
        refused !== null &&
        agentSessionFailureStatedByRow(refused.rejection, session?.startFailureFacts ?? noItems)
      }
      roster={session?.subagentRoster}
      actionablePromptIds={session?.hostWork?.actionablePromptIds}
    />
  )
})

const BotGroupTurnContent = memo(function BotGroupTurnContent({
  hostId,
  groupId,
  threadId,
  turn,
  line,
  journalItems,
  openerKeepsTurn,
  workingElsewhere,
  submissions,
  submission,
  queued,
  refused,
  refusalInComposer,
  roster,
  actionablePromptIds,
  onStop,
  onReply,
  scrollMessageToTop,
  files,
  roomLinks,
  roomRows,
  tabId,
  isVisible
}: BotGroupTurnProps &
  ReturnType<typeof useBotGroupDisplayTurn> & {
    submissions: BotGroupSession['submissions']
    submission: BotGroupSession['submissions'][number] | undefined
    queued?: boolean
    refused: BotGroupSession['submissions'][number] | null
    /** The composer says why the bot could not start, so its turns only say they did not. */
    refusalInComposer: boolean
    roster?: BotGroupSession['subagentRoster']
    actionablePromptIds: NativeChatTranscriptRowContext['actionablePromptIds']
  }): React.JSX.Element | null {
  const t = useTranslate()
  useUiLanguageRevision()
  const agentsVersion = useHostStructuredAgentsVersion()
  const turnAgentLabel = recomputeOn([agentsVersion], () =>
    structuredAgentLabel(turn.agent, hostId)
  )
  const bot = useMemo(
    () => ({
      hostId,
      id: turn.botId,
      name: turn.botName,
      avatar: turn.avatar,
      avatarColor: turn.avatarColor,
      avatarOutfit: turn.avatarOutfit
    }),
    [hostId, turn.botId, turn.botName, turn.avatar, turn.avatarColor, turn.avatarOutfit]
  )
  const { src, outfit } = useBotAvatarLook(bot)
  const replyBot = useMemo(
    () => ({ botId: turn.botId, botName: turn.botName }),
    [turn.botId, turn.botName]
  )
  const { items, agentSwitch, expanded, toggleExpanded } = useBotGroupTurnRows({
    hostId,
    groupId,
    threadId,
    operationId: turn.operationId,
    hasFrozenItems: turn.frozenItems !== undefined,
    journalItems
  })
  const quiet = !!line && isOwnLine(line) && isQuietBotGroupWake(turn, items, true)
  const canonical = items.find((item) => item.body.kind === 'turn')
  const lifecycle = canonical?.body.kind === 'turn' ? canonical.body : null
  const settledLifecycle = lifecycle && lifecycle.state !== 'running' ? lifecycle : null
  const finished = botGroupTurnHasSavedEnd(turn)
  const working = !finished && !turn.revoked && lifecycle?.state === 'running'
  const notStarted = refused !== null || turn.error !== undefined
  const refusalText =
    turn.error !== undefined
      ? botCodedText(turn.error, turn.failure, t)
      : refused && !refusalInComposer
        ? agentSessionWriteNoticeText(botGroupRefusalParts(refused, turnAgentLabel))
        : null
  const savedStatus = !settledLifecycle && !notStarted ? botGroupSavedTurnStatus(turn) : null
  const savedEnded = savedStatus !== null && 'ended' in savedStatus
  const status = useMemo<NativeChatTurnStatus>(
    () =>
      settledLifecycle
        ? {
            thinking: false,
            startedAt: settledLifecycle.startedAt ?? null,
            workedSeconds:
              (settledLifecycle.durationMs ??
                (settledLifecycle.completedAt !== undefined &&
                settledLifecycle.startedAt !== undefined
                  ? settledLifecycle.completedAt - settledLifecycle.startedAt
                  : 0)) / 1000,
            verdict: settledLifecycle.outcome
          }
        : savedStatus && 'workedSeconds' in savedStatus
          ? {
              thinking: false,
              startedAt: null,
              workedSeconds: savedStatus.workedSeconds,
              verdict: savedStatus.verdict
            }
          : {
              thinking: false,
              startedAt: lifecycle?.startedAt ?? null,
              workedSeconds: null,
              verdict: lifecycle?.outcome
            },
    [lifecycle, savedStatus, settledLifecycle]
  )
  const projection = useMemo(() => desktopStructuredTranscript.transcript(items), [items])
  const transcriptRows = useMemo(
    () => withLatestBotGroupReconnects(projection.messages, items, turn.agent),
    [projection.messages, items, turn.agent]
  )
  const project = useMemo(() => createNativeChatMessageListProjection(), [])
  const projected = useMemo(
    () => project(transcriptRows, { items, submissions }),
    [project, transcriptRows, items, submissions]
  )
  const messages = useMemo(
    () =>
      withBotGroupTurnAnswer(
        projected.conversation.filter((message) => message.role !== 'user'),
        { operationId: turn.operationId, answer: turn.answer, reply: turn.reply }
      ),
    [projected.conversation, turn.operationId, turn.answer, turn.reply]
  )
  // Each room turn opens its subagents in place, as a chat pane does, keyed to this turn.
  const subagentKey = `bot-group-turn:${turn.operationId}`
  const openId = useNativeChatOpenSubagent(subagentKey)?.agentId ?? null
  const subagentView = useMemo<NativeChatSubagentView>(
    () => ({
      agentId: openId,
      open: (agentId) => openNativeChatSubagent(subagentKey, agentId),
      noteParent: (parentId) =>
        openId === null ? undefined : noteNativeChatSubagentParent(subagentKey, openId, parentId)
    }),
    [openId, subagentKey]
  )
  const scope = useNativeChatSubagentView({
    view: subagentView,
    conversation: messages,
    subagentRows: projected.subagentRows,
    roster,
    journalItems: items,
    isWorking: working
  })
  useBotGroupTranscriptRows(roomRows, turn.operationId, quiet ? noItems : scope.messages, replyBot)
  const subagentOpen = scope.agentId !== null
  const scopeMessages = scope.messages
  const subagentHeads = scope.heads
  const expandedKeys = useMemo(
    () => (expanded ? new Set([turn.operationId]) : new Set<string>()),
    [expanded, turn.operationId]
  )
  const showsMcpApp = useNativeChatMcpAppShown()
  // A turn that changed files, its subagents' included, did not have "nothing to report".
  const quietAfterChanges = useMemo(() => {
    // Diffing long edits is slow, so only a turn with a quiet result pays for it.
    if (
      working ||
      subagentOpen ||
      !messages.some(({ blocks }) =>
        blocks.some((block) => block.type === 'text' && isQuietBotResult(block.text))
      )
    ) {
      return false
    }
    const rows = [
      ...messages,
      ...[...projected.subagentRows.values()].flat().map((row) => row.message)
    ]
    const turnKeys = rows.map(() => turn.operationId)
    return nativeChatTurnDiffs(rows, turnKeys).has(turn.operationId)
  }, [working, subagentOpen, messages, projected.subagentRows, turn.operationId])
  // The person's message was taken out above, so the room's rows cannot prove this turn quiet.
  // One that wrote to another member did not have "nothing to report" either.
  const partialTurnKey =
    subagentOpen || quietAfterChanges || turn.mailed?.length ? undefined : turn.operationId
  const { slots, foldedTurnOf } = useMemo(
    () =>
      buildNativeChatTranscript({
        messages: scopeMessages,
        partialTurnKey,
        // A subagent's own rows sit in no turn of the room's.
        turnKeys: scopeMessages.map(() => (subagentOpen ? undefined : turn.operationId)),
        liveTurnKey: working && !subagentOpen ? turn.operationId : undefined,
        receipts: projection.receipts,
        turnStatuses: {
          active: working && !subagentOpen ? status : null,
          completedByTurn: working || subagentOpen ? {} : { [turn.operationId]: status }
        },
        expandedTurnKeys: expandedKeys,
        turnDiffs: new Map(),
        isWorking: scope.working,
        lifecycleWorking: scope.working,
        subagentHeads,
        botAnswers: true,
        showsMcpApp
      }),
    [
      scopeMessages,
      subagentOpen,
      partialTurnKey,
      turn.operationId,
      working,
      projection.receipts,
      status,
      expandedKeys,
      scope.working,
      subagentHeads,
      showsMcpApp
    ]
  )
  const messageOf = (itemId: string) => nativeChatMessageIdOfItem(itemId, items, scopeMessages)
  useBotGroupTurnMessageLink({
    sessionId: turn.sessionId,
    isFolded: (itemId) => foldedTurnOf(messageOf(itemId)) !== undefined,
    rowKeyOf: (itemId) =>
      nativeChatSlotKeyAt(slots, nativeChatSlotIndexOf(slots, messageOf(itemId))),
    open: toggleExpanded,
    rootRef: roomLinks.rootRef,
    scrollMessageToTop
  })
  const projectRows = useMemo(() => createBotGroupTurnSlots(), [])
  const rows = useMemo(() => projectRows(slots), [projectRows, slots])
  useRecheckNativeChatFileLinksWhenSettled(files?.existence ?? null, working)
  const openFileLink = useNativeChatFileLinkClick(
    files?.fileLinkContext ?? null,
    roomLinks.request,
    roomLinks.rootRef
  )
  const openFile = useNativeChatExplicitFileOpener(files?.fileLinkContext ?? null)
  // A member's file paths resolve in its own folder; web links open from the room's tab.
  const onLinkClick = useCallback<CommentMarkdownLinkClickHandler>(
    (event, href) =>
      (routeNativeChatHref(href).kind === 'file' ? openFileLink : roomLinks.onLinkClick)?.(
        event,
        href
      ),
    [openFileLink, roomLinks.onLinkClick]
  )
  const context: NativeChatTranscriptRowContext = {
    agentName: turnAgentLabel,
    executionHostId: hostId,
    runtimeContext: files?.runtimeContext,
    expandSignal: false,
    revealedDiff: null,
    taskListPredecessors: new Map(),
    expandedTurnIds: expandedKeys,
    onToggleExpandedTurn: toggleExpanded,
    onOpenSubagent: scope.open,
    onScrollMessageToTop: scrollMessageToTop,
    onRevealDiff: () => {},
    actionablePromptIds
  }
  const waiting = !finished && !lifecycle && !notStarted
  const membershipEnded = !finished && turn.revoked && lifecycle?.state !== 'completed'
  const pendingLabel = membershipEnded
    ? t('bots.groups.memberRemoved', 'Member removed')
    : waiting
      ? queued
        ? t('components.native-chat.queuedMessages.queued', 'Queued')
        : submission?.dispatchState === 'unknown'
          ? t('bots.groups.deliveryUnconfirmed', 'Delivery unconfirmed')
          : submission?.handoverRecorded && !submission.handedOverAt
            ? t('components.native-chat.queuedMessages.queued', 'Queued')
            : t('bots.groups.starting', 'Starting…')
      : notStarted
        ? t('bots.groups.notStarted', 'Not started')
        : savedEnded
          ? t('components.agentChildRow.ended', 'Ended')
          : undefined
  const noReplyKind =
    (!settledLifecycle || turn.continuedBy !== undefined) && !notStarted && messages.length === 0
      ? botGroupSavedTurnNoReplyKind(turn)
      : null
  const noReplyLabel = botGroupNoReplyLabel(noReplyKind, t)
  if (quiet) {
    return (
      agentSwitch && <NativeChatHarnessSwitchedRow look={agentSwitch} executionHostId={hostId} />
    )
  }
  if (openerKeepsTurn && (!working || workingElsewhere)) {
    return line ? <BotGroupPeerRequestLine message={line} /> : null
  }
  return (
    <BotGroupTranscriptOwner
      context={files}
      sessionId={turn.sessionId}
      tabId={tabId}
      isVisible={isVisible}
    >
      {line && (!line.question || line.answeredBy) ? (
        <BotGroupPeerRequestLine message={line} />
      ) : null}
      {agentSwitch ? (
        <NativeChatHarnessSwitchedRow look={agentSwitch} executionHostId={hostId} />
      ) : null}
      <NativeChatLinkProviders links={{ onLinkClick, openFile }}>
        <section
          data-group-turn={turn.operationId}
          data-native-chat-message-id={turn.operationId}
          data-group-bot={turn.botId}
          className={cn('relative space-y-4', NATIVE_CHAT_ROW_LANDING_RING)}
          onKeyDown={(event) => closeNativeChatSubagentOnEscape(event, subagentKey)}
        >
          {line?.question && roomLinks.openQuestion ? (
            <BotGroupQuotedQuestion question={line.question} onOpen={roomLinks.openQuestion} />
          ) : null}
          <NativeChatWorkingStatus
            bot={{ name: turn.botName, src, outfit, fallback: botFallback(bot), showName: true }}
            {...status}
            pendingLabel={pendingLabel}
            workedSeconds={
              membershipEnded || waiting || notStarted || savedEnded ? 0 : status.workedSeconds
            }
            expanded={expanded}
            onToggleExpanded={
              lifecycle || savedStatus || (turn.revoked && groupId) ? toggleExpanded : undefined
            }
            actions={
              <>
                {!turn.revoked && !notStarted && (working || waiting) ? (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('bots.groups.stopValue', 'Stop {{value0}}', {
                      value0: turn.botName
                    })}
                    onClick={() => onStop(turn.botId)}
                  >
                    <Square className="size-3" />
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('bots.groups.replyToValue', 'Reply to {{value0}}', {
                    value0: turn.botName
                  })}
                  onClick={() => onReply(turn.botId)}
                >
                  <Reply className="size-3.5" />
                </Button>
              </>
            }
          />
          {refusalText ? (
            <p role="alert" className="text-sm text-chat-warning [overflow-wrap:anywhere]">
              {refusalText}
            </p>
          ) : null}
          {noReplyLabel ? (
            <p className="text-sm text-chat-foreground-faint">{noReplyLabel}</p>
          ) : null}
          {scope.bar}
          {scope.lead}
          <NativeChatBotAnswerContext value>
            <NativeChatReplyBotContext value={replyBot}>
              <NativeChatTranscriptRowStack slots={rows} context={context} />
            </NativeChatReplyBotContext>
          </NativeChatBotAnswerContext>
          <BotGroupLimitLine hostId={hostId} sessionId={turn.sessionId} items={items} />
        </section>
      </NativeChatLinkProviders>
    </BotGroupTranscriptOwner>
  )
})
