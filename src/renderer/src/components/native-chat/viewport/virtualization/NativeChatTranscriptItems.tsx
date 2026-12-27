import { stageBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { NativeChatWaitingAgentMailRows } from '../../queue/NativeChatWaitingAgentMailRows'
import { Fragment, useCallback, useMemo, useRef } from 'react'
import { NativeChatMessageOrderContext } from '../../messages/rows/native-chat-message-order'
import {
  a2uiTranscriptRankOf,
  type A2uiTranscriptRank
} from '#shared/native-chat/a2ui/native-chat-a2ui-order'
import {
  NativeChatTranscriptRow,
  type NativeChatTranscriptRowContext
} from '../../messages/rows/NativeChatTranscriptRow'
import {
  nativeChatSlotKey,
  nativeChatSlotKeys
} from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { nativeChatSlotLeavesWhole } from '../../conversation/slots/native-chat-quiet-turn-rows'
import { nativeChatSlotJoinsActivityAbove } from '../../conversation/slots/native-chat-activity-row-joins'
import {
  useNativeChatTimedRows,
  type NativeChatTimedRow
} from '../../conversation/slots/native-chat-timed-rows'
import type { NativeChatTranscriptWindow } from './native-chat-transcript-window-types'
import type { NativeChatNewRowsMarkerState } from '../new-rows/native-chat-new-rows-marker'
import {
  NativeChatHeldTextSessionContext,
  NativeChatReplyRevealsContext,
  NativeChatSaveFallbackContext,
  useNativeChatReplyReveals
} from '../../markdown/native-chat-reply-reveals'
import { NativeChatImageGallery } from '../../media/images/gallery/NativeChatImageGallery'
import type { NativeChatNavigationRequest } from '../navigation/use-native-chat-transcript-navigation'
import { NativeChatFindLayoutAnchor } from '../find/NativeChatFindLayoutAnchor'

/** Mounted rows own their height; only unloaded gaps use cached measurements. */
export function NativeChatTranscriptItems({
  transcriptKey,
  slots,
  timedRows,
  loadedMessageIds,
  context,
  window,
  isFollowingEnd,
  navigationRequest,
  newRowsMarker
}: {
  /** Names the transcript shown; a reused surface switching it drops the previous one's reveals. */
  transcriptKey: string
  slots: readonly NativeChatTranscriptSlot[]
  /** Rows from outside the conversation, each drawn after the message it followed in time. */
  timedRows?: readonly NativeChatTimedRow[]
  loadedMessageIds: ReadonlySet<string>
  context: NativeChatTranscriptRowContext
  window: NativeChatTranscriptWindow
  isFollowingEnd: () => boolean
  navigationRequest?: Pick<NativeChatNavigationRequest, 'railJump' | 'revealIndex'>
  newRowsMarker?: NativeChatNewRowsMarkerState
}): React.JSX.Element {
  const { newKeys, sizerRef, virtualItems, scrollMargin, measureRow, totalSize } = window
  const firstStart = virtualItems[0]?.start ?? scrollMargin
  // Reveals need a fresh array on each revision, even when the virtualizer can keep its keys.
  const keySlots = stageBesideStreamedText(slots)
  // One rank object per message, so a row's context identity survives unrelated re-renders.
  const messageRanks = useMemo(() => {
    const ranks = new Map<string, A2uiTranscriptRank>()
    for (const slot of slots) {
      if (slot.kind === 'message') {
        const rank = a2uiTranscriptRankOf(slot.message)
        if (rank !== undefined) {
          ranks.set(slot.message.id, rank)
        }
      }
    }
    return ranks
  }, [slots])
  const rowKeys = useMemo(() => nativeChatSlotKeys(keySlots, newKeys), [newKeys, keySlots])
  const replyReveals = useNativeChatReplyReveals(
    transcriptKey,
    rowKeys,
    loadedMessageIds,
    context.heldTextSession
  )
  const placed = useNativeChatTimedRows(slots, timedRows)
  const rowContext = useMemo(
    () => (placed ? { ...context, timedRows: placed.afterMessage } : context),
    [context, placed]
  )
  const { railJump, revealIndex } = navigationRequest ?? {}
  const transcript = useRef<HTMLDivElement>(null)
  const setTranscript = useCallback(
    (node: HTMLDivElement | null) => {
      transcript.current = node
      sizerRef(node)
    },
    [sizerRef]
  )
  return (
    <NativeChatReplyRevealsContext.Provider value={replyReveals}>
      <NativeChatHeldTextSessionContext.Provider value={context.heldTextSession}>
        <NativeChatSaveFallbackContext.Provider value={context.savesAsRepliesGrow ?? false}>
          <NativeChatImageGallery loadedMessageIds={loadedMessageIds}>
            <NativeChatFindLayoutAnchor
              unfolded={window.unfoldedForFind}
              transcript={transcript}
              isFollowingEnd={isFollowingEnd}
              restore={window.restoreFindAnchor}
            >
              <div
                ref={setTranscript}
                data-native-chat-window
                data-native-chat-gallery-root=""
                className="relative w-full"
              >
                {/* Removing a focused row can force layout while the old window is being unmounted. */}
                <div aria-hidden style={{ height: Math.max(0, firstStart - scrollMargin) }} />
                {virtualItems.map((item, position) => {
                  const slot = slots[item.index]
                  if (!slot) {
                    return null
                  }
                  const previous = virtualItems[position - 1]
                  const orderRank =
                    slot.kind === 'message' ? messageRanks.get(slot.message.id) : undefined
                  const leavesWhole = nativeChatSlotLeavesWhole(slot)
                  return (
                    <Fragment key={item.key}>
                      {previous && (
                        <div
                          aria-hidden
                          style={{ height: Math.max(0, item.start - previous.end) }}
                        />
                      )}
                      <NativeChatMessageOrderContext.Provider value={orderRank}>
                        {/* A leaving row's negative top margin passes through to close the gap before it. */}
                        <div
                          data-index={item.index}
                          data-native-chat-row-key={rowKeys[item.index]}
                          data-native-chat-message-id={
                            slot.kind === 'message' ? slot.message.id : undefined
                          }
                          ref={measureRow}
                          className={leavesWhole ? 'w-full' : 'flow-root w-full'}
                        >
                          <NativeChatTranscriptRow
                            slot={slot}
                            revealedMember={
                              item.index === revealIndex && railJump?.offset === undefined
                                ? railJump?.messageId
                                : undefined
                            }
                            context={rowContext}
                            newRowsMarker={
                              rowKeys[item.index] === newRowsMarker?.key ? newRowsMarker : undefined
                            }
                            newRowsMarkerBelow={
                              newRowsMarker?.place === 'above-row' &&
                              rowKeys[item.index + 1] === newRowsMarker.key
                            }
                            joinsActivityAbove={nativeChatSlotJoinsActivityAbove({
                              slot,
                              previous: slots[item.index - 1],
                              timedRowsAfter: placed?.afterMessage,
                              markerKey: newRowsMarker?.key,
                              leavesWhole
                            })}
                          />
                        </div>
                      </NativeChatMessageOrderContext.Provider>
                    </Fragment>
                  )
                })}
                <div
                  aria-hidden
                  style={{
                    height: Math.max(
                      0,
                      totalSize - ((virtualItems.at(-1)?.end ?? scrollMargin) - scrollMargin)
                    )
                  }}
                />
              </div>
            </NativeChatFindLayoutAnchor>
            {placed?.unplaced.map(({ key, node }) => (
              <div key={key}>{node}</div>
            ))}
          </NativeChatImageGallery>
        </NativeChatSaveFallbackContext.Provider>
      </NativeChatHeldTextSessionContext.Provider>
    </NativeChatReplyRevealsContext.Provider>
  )
}

/** Rows drawn after the live turn's activity, outside the window: few, and the newest there are. */
export function NativeChatWaitingTranscriptItems({
  slots,
  context,
  agentMail = true
}: {
  slots: readonly NativeChatTranscriptSlot[]
  context: NativeChatTranscriptRowContext
  /** Ends with other agents' waiting mail; rows stacked outside a conversation have none. */
  agentMail?: boolean
}): React.JSX.Element {
  return (
    <>
      {slots.map((slot, index) => {
        const leavesWhole = nativeChatSlotLeavesWhole(slot)
        return (
          // Wrapped as windowed rows are, and indexed so a returning reader's place names this message.
          <div
            key={nativeChatSlotKey(slot)}
            data-native-chat-waiting-index={index}
            data-native-chat-row-key={nativeChatSlotKey(slot)}
            className={leavesWhole ? 'w-full' : 'flow-root w-full'}
          >
            <NativeChatTranscriptRow
              slot={slot}
              context={context}
              joinsActivityAbove={nativeChatSlotJoinsActivityAbove({
                slot,
                previous: slots[index - 1],
                timedRowsAfter: context.timedRows,
                markerKey: undefined,
                leavesWhole
              })}
            />
          </div>
        )
      })}
      {agentMail ? <NativeChatWaitingAgentMailRows /> : null}
    </>
  )
}

/** Unwindowed rows with the gap the transcript column gives its rows; a continuing row's negative
 *  bottom margin is written against that gap, so rows outside the column must stack here. */
export function NativeChatTranscriptRowStack({
  slots,
  context
}: {
  slots: readonly NativeChatTranscriptSlot[]
  context: NativeChatTranscriptRowContext
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-4">
      <NativeChatWaitingTranscriptItems slots={slots} context={context} agentMail={false} />
    </div>
  )
}
