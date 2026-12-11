import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { useTranslate } from '@/i18n/use-translate'
import { memo, useCallback, useMemo, type ReactNode } from 'react'
import { useBotGroupTurnRows } from './use-bot-group-turn-rows'
import { createNativeChatMessageListProjection } from '../native-chat/conversation/projection/native-chat-message-list-projection'
import { Reply, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { NativeChatWorkingStatus } from '../native-chat/conversation/turns/NativeChatWorkingStatus'
import type { NativeChatTranscriptRowContext } from '../native-chat/messages/rows/NativeChatTranscriptRow'
import { NativeChatTranscriptRowStack } from '../native-chat/viewport/virtualization/NativeChatTranscriptItems'
import { desktopStructuredTranscript } from '../native-chat/conversation/projection/structured-agent-session-message-projection'
import { buildNativeChatTranscriptSlots } from '../native-chat/conversation/slots/native-chat-transcript-slots'
import { useNativeChatSubagentScope } from '../native-chat/subagents/use-native-chat-subagent-scope'
import {
  closeNativeChatSubagentOnEscape,
  noteNativeChatSubagentParent,
  openNativeChatSubagent,
  useNativeChatOpenSubagent,
  type NativeChatSubagentView
} from '../native-chat/subagents/native-chat-open-subagent'
import { useBotAvatarLook } from './bot-avatar-image'
import { botFallback } from '../../../../shared/bots/bot-avatar-fallback'
import {
  botGroupSavedTurnNoReplyKind,
  botGroupSavedTurnStatus,
  botGroupTurnHasSavedEnd,
  type BotGroupMessage,
  type BotGroupTurn as Turn,
  withBotGroupTurnAnswer
} from '../../../../shared/bots/bot-group'
import type { BotGroupTurnSession } from './bot-group-turn-live-status'
import type { NativeChatTurnStatus } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-status'

import { BotGroupTranscriptOwner, type useBotGroupFileContexts } from './BotGroupTranscriptOwner'
import {
  useNativeChatExplicitFileOpener,
  useNativeChatFileLinkClick
} from '../native-chat/links/actions/use-native-chat-file-link-click'
import { useRecheckNativeChatFileLinksWhenSettled } from '../native-chat/links/actions/use-native-chat-file-link-existence'
import { NativeChatLinkProviders } from '../native-chat/links/actions/NativeChatLinkProviders'
import { NativeChatBotAnswerContext } from '../native-chat/messages/rows/native-chat-bot-answer-context'
import type { CommentMarkdownLinkClickHandler } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { routeNativeChatHref } from '../../../../shared/native-chat/file-access/native-chat-href-routing'
import type { BotGroupRoomLinks } from './use-bot-group-room-links'
import { type BotGroupTranscriptRows, useBotGroupTranscriptRows } from './bot-group-transcript-rows'
import { botCodedText } from '../../../../shared/bots/bot-failure-copy'
import { isQuietBotGroupWake } from '../../../../shared/bots/bot-group-quiet-wake'
import { BotGroupPeerRequestLine } from './BotGroupPeerRequestLine'
import { BotGroupTurnWorkerWaitingBadge } from './BotGroupTurnWorkerWaitingBadge'
import type { OrchestrationSessionWorker } from '../../../../shared/orchestration-session-workers'
const noItems: never[] = []
const noWorkers: readonly OrchestrationSessionWorker[] = []
export const BotGroupTurn = memo(function BotGroupTurn({
  hostId,
  groupId,
  threadId,
  turn,
  line,
  detached,
  allowQuietWake,
  session,
  onStop,
  onReply,
  scrollMessageToTop,
  files,
  roomLinks,
  roomRows,
  tabId,
  isVisible,
  activeWorkers = noWorkers,
  threadRail,
  beforeBody
}: {
  /** The group's host, which runs its members. */
  hostId: ExecutionHostId
  groupId?: string
  threadId?: string
  turn: Turn
  line?: BotGroupMessage
  detached?: true
  allowQuietWake?: boolean
  files: ReturnType<typeof useBotGroupFileContexts> extends Map<string, infer Context>
    ? Context | null
    : never
  roomLinks: BotGroupRoomLinks
  roomRows: BotGroupTranscriptRows
  tabId: string
  isVisible: boolean
  session?: BotGroupTurnSession
  /** Live, unsettled background workers associated with `turn.workerDispatchIds`. */
  activeWorkers?: readonly OrchestrationSessionWorker[]
  onStop: (botId: string) => void
  onReply: (botId: string) => void
  scrollMessageToTop: (element: HTMLElement) => void
  /** Optional Reddit-style left threadline rail aligned beneath this turn's avatar. */
  threadRail?: ReactNode
  /** Optional inline metadata shown at the top of the indented body column. */
  beforeBody?: ReactNode
}): React.JSX.Element | null {
  const t = useTranslate()
  useUiLanguageRevision()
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
  const submissions = session?.submissions ?? noItems
  const readTurn = session?.groupTurnItems
  const journalItems = useMemo(
    () => turn.frozenItems ?? readTurn?.(turn.operationId, turn.workerDispatchIds) ?? noItems,
    [turn.frozenItems, turn.operationId, turn.workerDispatchIds, readTurn]
  )
  const { items, expanded, toggleExpanded } = useBotGroupTurnRows({
    hostId,
    groupId,
    threadId,
    operationId: turn.operationId,
    hasFrozenItems: turn.frozenItems !== undefined,
    journalItems
  })
  const canHide = Boolean(line || detached || allowQuietWake)
  const quiet = useMemo(
    () => canHide && isQuietBotGroupWake(turn, items, detached),
    [canHide, turn, items, detached]
  )
  const canonical = items.find((item) => item.body.kind === 'turn')
  const lifecycle = canonical?.body.kind === 'turn' ? canonical.body : null
  const settledLifecycle = lifecycle && lifecycle.state !== 'running' ? lifecycle : null
  const submission = submissions.find(
    (item) => item.clientMessageId === turn.operationId || item.queuedMessageId === turn.operationId
  )
  const queued = session?.queuedMessages?.holds(turn.operationId)
  const finished = botGroupTurnHasSavedEnd(turn)
  const working = !finished && !turn.revoked && lifecycle?.state === 'running'
  const rejection =
    (turn.error === undefined ? null : botCodedText(turn.error, turn.failure, t)) ??
    (submission?.dispatchState === 'rejected' ? submission.reason : null)
  const savedStatus = !settledLifecycle && !rejection ? botGroupSavedTurnStatus(turn) : null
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
  const project = useMemo(() => createNativeChatMessageListProjection(), [])
  const projected = useMemo(
    () => project(projection.messages, { items, submissions }),
    [project, projection.messages, items, submissions]
  )
  const messages = useMemo(
    () =>
      withBotGroupTurnAnswer(
        projected.conversation.filter((message) => message.role !== 'user'),
        { operationId: turn.operationId, answer: turn.answer, reply: turn.reply }
      ),
    [projected.conversation, turn.operationId, turn.answer, turn.reply]
  )
  useBotGroupTranscriptRows(roomRows, turn.operationId, quiet ? noItems : messages)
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
  const scope = useNativeChatSubagentScope({
    view: subagentView,
    conversation: messages,
    subagentRows: projected.subagentRows,
    roster: session?.subagentRoster,
    journalItems: items,
    journalSubmissions: submissions,
    latestTurn: undefined,
    isWorking: working
  })
  const subagentOpen = scope.agentId !== null
  const scopeMessages = scope.messages
  const subagentHeads = scope.heads
  const expandedKeys = useMemo(
    () => (expanded ? new Set([turn.operationId]) : new Set<string>()),
    [expanded, turn.operationId]
  )
  const slots = useMemo(
    () =>
      buildNativeChatTranscriptSlots({
        messages: scopeMessages,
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
        botAnswers: true
      }),
    [
      scopeMessages,
      subagentOpen,
      turn.operationId,
      working,
      projection.receipts,
      status,
      expandedKeys,
      scope.working,
      subagentHeads
    ]
  )
  // The turn's own header line draws its status; its rows must not draw it again.
  const rows = useMemo(
    () => slots.map((slot) => (slot.kind === 'message' ? { ...slot, status: undefined } : slot)),
    [slots]
  )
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
    runtimeContext: files?.runtimeContext,
    expandSignal: false,
    revealedDiff: null,
    taskListPredecessors: new Map(),
    expandedTurnIds: expandedKeys,
    onToggleExpandedTurn: toggleExpanded,
    onOpenSubagent: scope.open,
    onScrollMessageToTop: scrollMessageToTop,
    onRevealDiff: () => {},
    actionablePromptIds: session?.hostWork?.actionablePromptIds
  }
  const waiting = !finished && !lifecycle && !rejection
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
      : rejection
        ? t('bots.groups.notStarted', 'Not started')
        : savedEnded
          ? t('components.agentChildRow.ended', 'Ended')
          : undefined
  const noReplyKind =
    !settledLifecycle && !rejection && messages.length === 0
      ? botGroupSavedTurnNoReplyKind(turn)
      : null
  const noReplyLabel =
    noReplyKind === 'stopped'
      ? t('components.native-chat.subagents.stoppedBeforeReply', 'Stopped before replying')
      : noReplyKind === 'no-reply'
        ? t('components.native-chat.subagents.noReply', 'Ended without a reply')
        : null
  if (quiet) {
    return null
  }
  const bodyContent = (
    <>
      {rejection ? (
        <p role="alert" className="text-sm text-chat-warning [overflow-wrap:anywhere]">
          {rejection}
        </p>
      ) : null}
      {noReplyLabel ? <p className="text-sm text-chat-foreground-faint">{noReplyLabel}</p> : null}
      {scope.bar}
      {scope.lead}
      <NativeChatBotAnswerContext value>
        <NativeChatTranscriptRowStack slots={rows} context={context} />
      </NativeChatBotAnswerContext>
    </>
  )
  return (
    <BotGroupTranscriptOwner
      context={files}
      sessionId={turn.sessionId}
      tabId={tabId}
      isVisible={isVisible}
    >
      {line ? <BotGroupPeerRequestLine message={line} /> : null}
      {/* File links open on the member's host; room links go to the room. */}
      <NativeChatLinkProviders links={{ onLinkClick, openFile }}>
        <section
          data-group-turn={turn.operationId}
          data-group-bot={turn.botId}
          className={threadRail !== undefined ? 'space-y-0' : 'space-y-4'}
          onKeyDown={(event) => closeNativeChatSubagentOnEscape(event, subagentKey)}
        >
          <NativeChatWorkingStatus
            bot={{ name: turn.botName, src, outfit, fallback: botFallback(bot), showName: true }}
            avatarBadgeStatus={working || activeWorkers.length > 0 ? 'working' : null}
            {...status}
            pendingLabel={pendingLabel}
            workedSeconds={
              membershipEnded || waiting || rejection || savedEnded ? 0 : status.workedSeconds
            }
            expanded={expanded}
            onToggleExpanded={lifecycle || savedStatus ? toggleExpanded : undefined}
            statusExtra={
              !working && activeWorkers.length > 0 ? (
                <BotGroupTurnWorkerWaitingBadge workers={activeWorkers} />
              ) : undefined
            }
            actions={
              <>
                {!turn.revoked && !rejection && (working || waiting) ? (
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
          {threadRail !== undefined ? (
            <div className="grid grid-cols-[24px_minmax(0,1fr)] gap-x-2">
              <div className="relative">{threadRail}</div>
              <div className="min-w-0 space-y-3 pt-1.5 pb-0.5">
                {beforeBody}
                {bodyContent}
              </div>
            </div>
          ) : (
            bodyContent
          )}
        </section>
      </NativeChatLinkProviders>
    </BotGroupTranscriptOwner>
  )
})
