import type { BotChatIdentity } from '../../../bots/chats/use-bot-chat-identity'
import { memo, useCallback, useContext } from 'react'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { unsentCardOf } from '#shared/native-chat/transcript/continuation/native-chat-rejected-send-retry'
import { startNoticeSaysNotSent } from '#shared/agent-session/failures/agent-session-start-notice-words'
import { cn } from '@/lib/class-names'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { MessageRow, type NativeChatDeliveryNotice } from './NativeChatMessageRow'
import { NativeChatResolutionReceipt } from '../../prompts/NativeChatResolutionReceipt'
import { NativeChatTurnActivityLine } from '../reasoning/NativeChatTurnActivityLine'
import type { NativeChatLiveLine } from '#shared/native-chat/transcript/row-content/native-chat-live-line'
import { NativeChatWorkingStatus } from '../../conversation/turns/NativeChatWorkingStatus'
import { NativeChatQuietTurnLeave } from '../../conversation/turns/NativeChatQuietTurnLeave'
import { NativeChatTurnDiffRollup } from '../../tools/diffs/NativeChatTurnDiffRollup'
import { NativeChatOpenedPullRequestCard } from '../../tools/pull-requests/NativeChatOpenedPullRequestCard'
import { NativeChatSubagentHead } from '../../subagents/NativeChatSubagentHead'
import type { NativeChatTaskListPredecessors } from '../../../../../../shared/native-chat/input/task-lists/native-chat-task-list-history'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from '../../conversation/slots/native-chat-transcript-slots'
import { nativeChatSlotLeavesWhole } from '../../conversation/slots/native-chat-quiet-turn-rows'
import { nativeChatBarDrawsJoin } from '../../conversation/slots/native-chat-turn-bar-joins'
import type { NativeChatTimedRow } from '../../conversation/slots/native-chat-timed-rows'
import type {
  NativeChatDiffReveal,
  NativeChatDiffTarget
} from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import { NativeChatRewindContext } from '../actions/native-chat-rewind-context'
import { nativeChatRowOffersRewind } from '../../../../../../shared/native-chat/transcript/turns/native-chat-rewind-eligibility'
import { NativeChatForkContext } from '../actions/native-chat-fork-context'
import { nativeChatSlotOffersFork } from '../actions/native-chat-side-chat-fork-point'
import { isActionableStructuredAgentSessionPrompt } from '../../../../../../shared/agent-session/view/structured-agent-session-live-turn'
import { NativeChatNewRowsMarker } from '../../viewport/new-rows/NativeChatNewRowsMarker'
import type { NativeChatNewRowsMarkerState } from '../../viewport/new-rows/native-chat-new-rows-marker'
import { NativeChatBotUpdateFold } from './NativeChatBotUpdateFold'
import { NativeChatBotNeedsYouCards } from '../../bot-items/NativeChatBotNeedsYouCard'

/** Still a not-sent message, so it offers no reply or rewind, but with no line of its own. */
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every reader checks `text` and `sending` before drawing either.
const UNSENT_SAID_BY_CARD = {} as NativeChatDeliveryNotice

/** Memoize shared context so unchanged rows keep their props during transcript updates. */
export type NativeChatTranscriptRowContext = {
  turnBot?: BotChatIdentity | null
  /** Stands in the live turn's bar until the turn's first output. */
  barLine?: NativeChatLiveLine | null
  agentName?: string
  /** The agent's English name as its host writes it, for matching host words. */
  hostAgentName?: string
  /** The chat this transcript shows, so its replies draw at once only text their own chat held. */
  heldTextSession?: string
  /** Its agent saves replies as they grow, so a reply that redraws whole may show only saves. */
  savesAsRepliesGrow?: boolean
  /** The prompts the host says still wait on the person; absent from an older host. */
  actionablePromptIds?: readonly string[] | undefined
  expandSignal: boolean
  revealedDiff: NativeChatDiffReveal | null
  taskListPredecessors: ReadonlyMap<string, NativeChatTaskListPredecessors>
  expandedTurnIds: ReadonlySet<string>
  /** The conversation's newest turn, the only one an agent that forks at its tip can fork. */
  latestTurnKey?: string
  /** Keyed by message id: the user messages that did not go through, each with its own words. */
  deliveryNotices?: ReadonlyMap<string, NativeChatDeliveryNotice>
  /** Keyed by message id: rows from outside the conversation that came right after that message. */
  timedRows?: ReadonlyMap<string, readonly NativeChatTimedRow[]>
  structuredAttachments?: boolean
  runtimeContext?: RuntimeFileOperationArgs | null
  onToggleExpandedTurn: (turnKey: string) => void
  /** Opens a subagent's own view; absent where the transcript has none to open. */
  onOpenSubagent?: (agentId: string) => void
  onScrollMessageToTop: (element: HTMLElement) => void
  onRevealDiff: (target: NativeChatDiffTarget) => void
}

/**
 * Margins that space the "New" line evenly between what it separates: a full row gap above (16px
 * at the default size), trimmed below so the next text reads as far from the line as the block above.
 * Above the turn bar, the bar's own top padding asks for a deeper trim.
 */
function newRowsMarkerSpacing(
  place: NativeChatNewRowsMarkerState['place'],
  slot: Extract<NativeChatTranscriptSlot, { kind: 'message' }>
): string {
  // A turn with no prompt opens on its bar, which needs the deeper trim too.
  return place === 'above-row' && !(slot.statusAbove && slot.status) ? '-mb-0.5' : '-mb-1'
}

function timedRowsAfter(
  members: readonly NativeChatMessage[],
  timedRows: NativeChatTranscriptRowContext['timedRows']
): React.JSX.Element[] {
  return members.flatMap(
    (member) => timedRows?.get(member.id)?.map(({ key, node }) => <div key={key}>{node}</div>) ?? []
  )
}

/** Where a message is said not to be sent: on its own failed-start card, else on the line under it. */
function unsentWords(
  message: NativeChatMessage,
  { agentName, hostAgentName, deliveryNotices }: NativeChatTranscriptRowContext
): { deliveryNotice?: NativeChatDeliveryNotice; unsentMessage?: 'said' | 'unsaid' } {
  const card = unsentCardOf(message)
  const saidByCard = card !== undefined && startNoticeSaysNotSent(card, [agentName, hostAgentName])
  const notice = deliveryNotices?.get(message.id)
  const deliveryNotice = saidByCard && message.unsent && notice ? UNSENT_SAID_BY_CARD : notice
  if (message.answersUnsent === undefined) {
    return { deliveryNotice }
  }
  const saidByLine = deliveryNotices?.get(message.answersUnsent)?.text !== undefined
  return { deliveryNotice, unsentMessage: saidByLine && !saidByCard ? 'said' : 'unsaid' }
}

/** Wrap message, status and rollup for one virtualized measurement; internal spacing is the row’s, inter-row gaps the window’s. */
export const NativeChatTranscriptRow = memo(function NativeChatTranscriptRow({
  slot,
  context,
  revealedMember,
  newRowsMarker,
  newRowsMarkerBelow = false,
  joinsActivityAbove = false
}: {
  slot: NativeChatTranscriptSlot
  context: NativeChatTranscriptRowContext
  revealedMember?: string
  /** The "New" marker, when it draws in this row. */
  newRowsMarker?: NativeChatNewRowsMarkerState
  /** The "New" marker opens the next row, which then keeps the full gap below this one. */
  newRowsMarkerBelow?: boolean
  /** Opens 4 px below the row above's activity row (`nativeChatSlotJoinsActivityAbove`). */
  joinsActivityAbove?: boolean
}): React.JSX.Element {
  // Offered only on the conversation's own turn-opening prompts (`nativeChatRowOffersRewind`).
  const rewind = useContext(NativeChatRewindContext)
  const fork = useContext(NativeChatForkContext)
  const { expandSignal, onScrollMessageToTop, runtimeContext } = context
  const renderUpdate = useCallback(
    (update: NativeChatMessage) => (
      <MessageRow
        message={update}
        expandSignal={expandSignal}
        onScrollMessageToTop={onScrollMessageToTop}
        runtimeContext={runtimeContext}
      />
    ),
    [expandSignal, onScrollMessageToTop, runtimeContext]
  )
  if (slot.kind === 'subagent') {
    return (
      <NativeChatSubagentHead
        agentId={slot.agentId}
        entry={slot.entry}
        onOpen={context.onOpenSubagent}
      />
    )
  }
  const {
    message,
    turnKey,
    status,
    receipt,
    turnDiff,
    openedPullRequests,
    workRun,
    itemNotes,
    updates,
    needsYou
  } = slot
  // Rows drawn from the slot's own list: a note cluster's or a fold's members.
  const members = itemNotes ?? updates ?? [message]
  const { deliveryNotice, unsentMessage } = unsentWords(message, context)
  const predecessors = context.taskListPredecessors.get(message.id)
  const expanded = turnKey ? context.expandedTurnIds.has(turnKey) : undefined
  const marker = newRowsMarker ? (
    <NativeChatNewRowsMarker
      marker={newRowsMarker}
      className={newRowsMarkerSpacing(newRowsMarker.place, slot)}
    />
  ) : null
  // A settling quiet turn's bar fades alone, or with its whole row when nothing else draws in it.
  const leavesWhole = nativeChatSlotLeavesWhole(slot)
  const timedRowsBelow = members.some(
    (member) => (context.timedRows?.get(member.id)?.length ?? 0) > 0
  )
  const joinsBelow = nativeChatBarDrawsJoin(slot, { newRowsMarkerBelow, timedRowsBelow })
  const bar = status ? (
    <NativeChatWorkingStatus
      bot={context.turnBot}
      pendingLabel={
        context.barLine && status.workedSeconds === null ? (
          <NativeChatTurnActivityLine line={context.barLine} context={context} />
        ) : undefined
      }
      startedAt={status.startedAt}
      workedSeconds={status.workedSeconds}
      verdict={status.verdict}
      joinsBelow={joinsBelow}
      expanded={expanded === true}
      onToggleExpanded={
        slot.turnFolds && turnKey ? () => context.onToggleExpandedTurn(turnKey) : undefined
      }
    />
  ) : null
  const timedRows = timedRowsAfter(members, context.timedRows)
  const statusRow =
    bar && slot.leaving === 'bar' && !leavesWhole ? (
      <NativeChatQuietTurnLeave gap={slot.statusAbove ? 'below' : 'above'}>
        {bar}
      </NativeChatQuietTurnLeave>
    ) : (
      bar
    )
  const row = (
    // The negative margin shortens the measured row, which is what moves the next one up: the
    // agent's next step sits the small gap (8px) below. A row that holds its response's actions
    // keeps the gap whole, and so does a row whose last part ends a block (`endsBlock`). So
    // does a row the "New" line follows, so the line sits the same full gap below any row.
    <div
      data-native-chat-turn-key={turnKey}
      className={cn(
        'flex flex-col gap-4',
        slot.continuesTurn &&
          !slot.endsBlock &&
          !(slot.endsResponse && !slot.activeTurnIsWorking) &&
          !newRowsMarkerBelow &&
          !(slot.continuesIntoItem && timedRowsBelow) &&
          '-mb-2',
        // Into the row gap (gap-4) all but the one-line rows' own gap (gap-1.5,
        // NATIVE_CHAT_ACTIVITY_ROW_GAP_PX).
        joinsActivityAbove ? '-mt-2.5' : slot.joinsStaying && '-mt-2'
      )}
    >
      {newRowsMarker?.place === 'above-row' ? marker : null}
      {/* A turn with no user bubble carries its bar above its first row. */}
      {slot.statusAbove ? statusRow : null}
      {!slot.drawsMessage ? null : updates ? (
        <NativeChatBotUpdateFold
          updates={updates}
          foldKey={slot.botUpdateKey}
          arriving={slot.replacesRow}
          revealedMember={revealedMember}
          renderUpdate={renderUpdate}
        />
      ) : needsYou ? (
        <NativeChatBotNeedsYouCards
          items={needsYou}
          ownerBotId={message.botItemNote?.owner?.botId}
        />
      ) : itemNotes ? (
        <div className="flex flex-col gap-1.5">
          {itemNotes.map((note) => (
            <MessageRow
              key={note.id}
              message={note}
              expandSignal={context.expandSignal}
              onScrollMessageToTop={context.onScrollMessageToTop}
            />
          ))}
        </div>
      ) : receipt ? (
        <NativeChatResolutionReceipt
          body={receipt}
          disclosureId={message.id}
          runtimeContext={context.runtimeContext}
          awaiting={isActionableStructuredAgentSessionPrompt(
            message.id,
            context.actionablePromptIds
          )}
        />
      ) : (
        <MessageRow
          message={message}
          agentName={context.agentName}
          hostAgentName={context.hostAgentName}
          previousTodoWrite={predecessors?.todowrite}
          previousUpdatePlan={predecessors?.update_plan}
          revealedDiff={
            context.revealedDiff &&
            (workRun ?? [message]).some((member) => member.id === context.revealedDiff?.messageId)
              ? (context.revealedDiff ?? undefined)
              : undefined
          }
          expandSignal={context.expandSignal}
          activeTurnIsWorking={slot.activeTurnIsWorking}
          trailingRun={slot.trailingRun}
          continuesTurn={slot.continuesTurn}
          inAutomationTurn={slot.inAutomationTurn === true}
          inActingTurn={slot.inActingTurn === true}
          quietTurnFound={slot.quietTurnFound}
          endsResponse={slot.endsResponse}
          latestResponse={slot.latestResponse === true}
          onScrollMessageToTop={context.onScrollMessageToTop}
          deliveryNotice={deliveryNotice}
          unsentMessage={unsentMessage}
          onOpenSubagent={context.onOpenSubagent}
          runtimeContext={context.runtimeContext}
          structuredAttachments={context.structuredAttachments}
          rewind={
            nativeChatRowOffersRewind(
              message,
              { depth: 0, turnKey },
              deliveryNotice !== undefined
            ) &&
            (!rewind?.eligibleItemIds || rewind.eligibleItemIds.has(message.id))
              ? rewind
              : undefined
          }
          fork={
            fork &&
            nativeChatSlotOffersFork(slot, { chat: fork, latestTurnKey: context.latestTurnKey })
              ? fork.rowAction
              : undefined
          }
          workRun={workRun}
        />
      )}
      {slot.replacesRow ? (
        <NativeChatQuietTurnLeave gap="over">{renderUpdate(message)}</NativeChatQuietTurnLeave>
      ) : null}
      {newRowsMarker?.place === 'above-turn-bar' ? marker : null}
      {slot.statusAbove ? null : statusRow}
      {turnDiff ? <NativeChatTurnDiffRollup diff={turnDiff} /> : null}
      {openedPullRequests ? (
        <NativeChatOpenedPullRequestCard
          pullRequests={openedPullRequests}
          timestamp={message.timestamp}
        />
      ) : null}
      {leavesWhole ? null : timedRows}
    </div>
  )
  return (
    <NativeChatRowWithLeaving
      row={row}
      whole={leavesWhole}
      staying={leavesWhole ? timedRows : []}
      line={slot.leavingLine}
      slot={slot}
      context={context}
    />
  )
})

/** A row and what goes with it as its quiet turn fades: the row whole, and the live line it ended under. */
function NativeChatRowWithLeaving({
  row,
  whole,
  staying,
  line,
  slot,
  context
}: {
  row: React.JSX.Element
  whole: boolean
  /** Cards that stay when their row goes, so they stand outside what fades. */
  staying: readonly React.JSX.Element[]
  line: NativeChatMessageSlot['leavingLine']
  slot: NativeChatMessageSlot
  context: NativeChatTranscriptRowContext
}): React.JSX.Element {
  return (
    <>
      {whole ? <NativeChatQuietTurnLeave gap="row">{row}</NativeChatQuietTurnLeave> : row}
      {staying.length > 0 ? <div className="mt-4 flex flex-col gap-4">{staying}</div> : null}
      {/* Beside the row, not in it: a closing row would cut its last line off first. */}
      {line ? (
        <NativeChatQuietTurnLeave gap="line">
          <NativeChatTurnActivityLine line={line} context={context} above={slot} />
        </NativeChatQuietTurnLeave>
      ) : null}
    </>
  )
}
