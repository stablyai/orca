import type { BotChatIdentity } from '../../../bots/use-bot-chat-identity'
import { memo, useCallback, useContext } from 'react'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { cn } from '@/lib/class-names'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { MessageRow, type NativeChatDeliveryNotice } from './NativeChatMessageRow'
import { NativeChatResolutionReceipt } from '../../prompts/NativeChatResolutionReceipt'
import { NativeChatWorkingStatus } from '../../conversation/turns/NativeChatWorkingStatus'
import { NativeChatQuietTurnLeave } from '../../conversation/turns/NativeChatQuietTurnLeave'
import { NativeChatTurnDiffRollup } from '../../tools/diffs/NativeChatTurnDiffRollup'
import { NativeChatOpenedPullRequestCard } from '../../tools/pull-requests/NativeChatOpenedPullRequestCard'
import { NativeChatSubagentHead } from '../../subagents/NativeChatSubagentHead'
import type { NativeChatTaskListPredecessors } from '../../../../../../shared/native-chat/input/task-lists/native-chat-task-list-history'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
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
import { NativeChatHandOffContext } from '../actions/native-chat-hand-off-context'
import { nativeChatSlotOffersFork } from '../actions/native-chat-side-chat-fork-point'
import { nativeChatRowOffersHandOff } from '../../../../../../shared/native-chat/transcript/turns/native-chat-hand-off-offer'
import { isActionableStructuredAgentSessionPrompt } from '../../../../../../shared/agent-session/view/structured-agent-session-live-turn'
import { NativeChatNewRowsMarker } from '../../viewport/new-rows/NativeChatNewRowsMarker'
import type { NativeChatNewRowsMarkerState } from '../../viewport/new-rows/native-chat-new-rows-marker'
import { NativeChatBotUpdateFold } from './NativeChatBotUpdateFold'
import { NativeChatBotNeedsYouCards } from '../../bot-items/NativeChatBotNeedsYouCard'

/** Memoize shared context so unchanged rows keep their props during transcript updates. */
export type NativeChatTranscriptRowContext = {
  turnBot?: BotChatIdentity | null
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
  return place === 'above-row' && !(slot.statusAbove && slot.status)
    ? '-mb-0.5'
    : cn('-mb-1', NEW_LINE_UNDER_PROMPT_STRIP)
}

/**
 * Where a pointer hovers, a prompt's or an earlier reply's actions take no height: they draw over
 * the gap below (`data-native-chat-hover-strip`). The "New" line under them moves down by enough
 * that their glyphs clear its label by about 14px, whether or not they show,
 * so hovering never moves it. A prompt's buttons hang 24px below its bubble, a reply's 20px.
 */
// Anchored on the prompt's own container (`data-native-chat-prompt-row`), not its hover group:
// a took-over prompt sits in a wrapper that must not reveal its actions on hovering the divider.
const NEW_LINE_UNDER_PROMPT_STRIP =
  'can-hover:[[data-native-chat-prompt-row]:has([data-native-chat-hover-strip=prompt])+&]:mt-3'
/** The same room when the line opens the next row: the row above it grows by it. */
const ROW_ABOVE_NEW_LINE_STRIP_ROOM =
  'can-hover:has-[>:last-child_[data-native-chat-hover-strip=prompt]]:pb-3 can-hover:has-[>:last-child_[data-native-chat-hover-strip=reply]]:pb-2'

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
  const handOff = useContext(NativeChatHandOffContext)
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
  const deliveryNotice = context.deliveryNotices?.get(message.id)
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
  const joinsBelow = nativeChatBarDrawsJoin(slot, {
    newRowsMarkerBelow,
    timedRowsBelow: members.some((member) => (context.timedRows?.get(member.id)?.length ?? 0) > 0)
  })
  const bar = status ? (
    <NativeChatWorkingStatus
      bot={context.turnBot}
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
  const statusRow =
    bar && slot.leaving === 'bar' && !leavesWhole ? (
      <NativeChatQuietTurnLeave gap={slot.statusAbove ? 'below' : 'above'}>
        {bar}
      </NativeChatQuietTurnLeave>
    ) : (
      bar
    )
  const rowFork =
    fork && nativeChatSlotOffersFork(slot, { chat: fork, latestTurnKey: context.latestTurnKey })
      ? fork.rowAction
      : undefined
  const rowHandOff =
    !rowFork &&
    handOff &&
    nativeChatRowOffersHandOff(
      {
        message: slot.message,
        inSubagentSection: false,
        turnWorking: slot.activeTurnIsWorking
      },
      handOff
    )
      ? handOff.rowAction
      : undefined
  const row = (
    // The negative margin shortens the measured row, which is what moves the next one up: the
    // agent's next step sits the small gap (8px) below. A row that holds its response's actions
    // keeps the gap whole, and so does a row whose last part ends a block (`endsBlock`). So
    // does a row the "New" line follows, so the line sits the same full gap below any row.
    <div
      className={cn(
        'flex flex-col gap-4',
        slot.continuesTurn &&
          !slot.endsBlock &&
          !(slot.endsResponse && !slot.activeTurnIsWorking) &&
          !newRowsMarkerBelow &&
          '-mb-2',
        newRowsMarkerBelow && ROW_ABOVE_NEW_LINE_STRIP_ROOM,
        // Into the row gap (gap-4) all but the one-line rows' own gap (gap-1.5,
        // NATIVE_CHAT_ACTIVITY_ROW_GAP_PX).
        joinsActivityAbove && '-mt-2.5'
      )}
    >
      {newRowsMarker?.place === 'above-row' ? marker : null}
      {/* A turn with no user bubble carries its bar above its first row. */}
      {slot.statusAbove ? statusRow : null}
      {!slot.drawsMessage ? null : updates ? (
        <NativeChatBotUpdateFold
          updates={updates}
          foldKey={slot.botUpdateKey}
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
          endsResponse={slot.endsResponse}
          latestResponse={slot.latestResponse === true}
          onScrollMessageToTop={context.onScrollMessageToTop}
          deliveryNotice={deliveryNotice}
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
          fork={rowFork}
          handOff={rowHandOff}
          workRun={workRun}
        />
      )}
      {newRowsMarker?.place === 'above-turn-bar' ? marker : null}
      {slot.statusAbove ? null : statusRow}
      {turnDiff ? <NativeChatTurnDiffRollup diff={turnDiff} /> : null}
      {openedPullRequests ? (
        <NativeChatOpenedPullRequestCard
          pullRequests={openedPullRequests}
          timestamp={message.timestamp}
        />
      ) : null}
      {members.flatMap(
        (member) =>
          context.timedRows?.get(member.id)?.map(({ key, node }) => <div key={key}>{node}</div>) ??
          []
      )}
    </div>
  )
  return leavesWhole ? <NativeChatQuietTurnLeave gap="row">{row}</NativeChatQuietTurnLeave> : row
})
