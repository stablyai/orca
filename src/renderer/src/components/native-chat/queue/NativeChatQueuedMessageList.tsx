import { NativeChatQueuedMessageRows } from './NativeChatQueuedMessageRows'
import { QueuedMessagesBlockedReason } from './NativeChatQueuedMessageRowTools'
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Collapse } from '@/components/ui/collapse'
import { cn } from '@/lib/class-names'
import {
  NativeChatQueuedMessageCard,
  queuedMessageCardCaption
} from './NativeChatQueuedMessageCard'
import { NativeChatQueueHeader } from './NativeChatQueueHeader'
import type { StructuredAgentSessionQueuedMessagesController } from './use-structured-agent-session-queued-messages'
import {
  usageLimitHoldsCard,
  useQueueLimitLabel,
  useUsageLimitHoldsQueue
} from './use-usage-limit-holds-queue'
import type { AgentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { refocusAfterQueueAction } from './native-chat-queue-refocus'
import {
  headSendableQueuedMessageCard,
  queuedMessageCardNeedsAttention
} from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { clearAllTakes } from '#shared/native-chat/input/queued-messages/queued-message-edit'
import type { QueuedEditAttachTarget } from './editing/NativeChatQueuedMessageComposer'
import { invalidateNativeChatDockFit } from '../pane/dock/native-chat-dock-fit'
import { useNativeChatDockFitToken } from '../pane/dock/use-native-chat-dock-fit'
import { NATIVE_CHAT_QUEUE_FULL_ROWS, useNativeChatQueueRoom } from './use-native-chat-queue-room'

/** Keep host-held drafts outside the transcript until consumed; keep the live region mounted for the first card. */
export function NativeChatQueuedMessageList({
  controller,
  chatWorktreeId,
  agentName,
  statedFailures,
  steerHeld = false,
  botPaused = false,
  hideSwitchBadge = false,
  retrySwitches,
  focusComposer,
  editAttachTo
}: {
  controller: StructuredAgentSessionQueuedMessagesController
  /** Where a card's sender is opened from; null shows it unlinked. */
  chatWorktreeId: string | null
  agentName?: string
  statedFailures?: readonly AgentSessionFailureFact[]
  /** The chat reads Stopping: no card steers into the turn a Stop is ending. */
  steerHeld?: boolean
  botPaused?: boolean
  /** Hide the "Switches to <agent>" badge before any turn has started. */
  hideSwitchBadge?: boolean
  /** Whether the agent picked for the next turn is another one; undefined with no pick. */
  retrySwitches?: boolean
  /** Where focus goes once Steer, Delete or a closing edit takes the focused card away. */
  focusComposer?: () => void
  /** The chat files added in a card's editor attach to, as its chat box attaches them. */
  editAttachTo?: QueuedEditAttachTarget
}): React.JSX.Element {
  const t = useTranslate()
  const blocked = useContext(QueuedMessagesBlockedReason) !== null
  const regionRef = useRef<HTMLDivElement>(null)
  const queueRef = useRef<HTMLDivElement>(null)
  const foldRef = useRef<HTMLButtonElement>(null)
  const unitRef = useRef<HTMLSpanElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const { cards, pause, sendAll } = controller
  const limitHeld = useUsageLimitHoldsQueue()
  const limit = useQueueLimitLabel(limitHeld, controller)
  const held = Boolean(pause || limit)
  const clearable = useMemo(() => held && cards.some(clearAllTakes), [cards, held])
  const listId = useId()
  const [expanded, setExpanded] = useState(true)
  // The person unfolded a queue the dock had folded for room; that choice wins until the queue empties.
  const [userOpen, setUserOpen] = useState(false)
  const [showAll, setShowAll] = useState(false)
  // A row holding focus keeps the list from folding for room; the header's own controls do not.
  const [listFocused, setListFocused] = useState(false)
  // Collapsing is local to this queue's run: once it empties, the next card shows open.
  if (cards.length === 0 && (!expanded || userOpen || showAll)) {
    setExpanded(true)
    setUserOpen(false)
    setShowAll(false)
  }
  const focusBeforeCapping = (cap: number): void => {
    const list = listRef.current
    const active = list?.ownerDocument.activeElement
    if (
      list?.contains(active ?? null) &&
      Array.from(list.children)
        .slice(cap)
        .some((row) => row.contains(active ?? null))
    ) {
      ;(moreRef.current ?? foldRef.current)?.focus({ preventScroll: true })
    }
  }
  const editing = controller.editor !== undefined
  // An editor opened elsewhere (Edit on a waiting agent message in the transcript) must be seen;
  // once open, the person may still fold the list.
  const [editSeen, setEditSeen] = useState(editing)
  if (editing !== editSeen) {
    setEditSeen(editing)
    if (editing && !expanded) {
      setExpanded(true)
    }
  }
  const rowCap = useNativeChatQueueRoom(regionRef, unitRef, (cap) => {
    if (!showAll && !editing) {
      focusBeforeCapping(cap)
    }
  })
  // Expansion lasts while the list is capped below full (a question or a short pane), not past it.
  if (rowCap >= NATIVE_CHAT_QUEUE_FULL_ROWS && showAll) {
    setShowAll(false)
  }
  const fitFolded =
    useNativeChatDockFitToken(regionRef, 'queue') && !userOpen && !editing && !listFocused
  const listShown = expanded && !fitFolded
  const hiddenCount = Math.max(0, cards.length - rowCap)
  const offersMore = !editing && rowCap < NATIVE_CHAT_QUEUE_FULL_ROWS && hiddenCount > 0
  const shownCards = offersMore && !showAll ? cards.slice(0, rowCap) : cards
  const newest = cards.at(-1)
  // Mail first in line is what the shortcut sends, so no card advertises it then.
  const steerableHead =
    controller.queueCapable && !controller.mailLeads && !limitHeld
      ? headSendableQueuedMessageCard(cards, controller.isWorking, controller.steerInterrupts)
      : null
  // The first attention card that states a failure: an unconfirmed one has no caption and must not hide a later Retry.
  const attentionCaption = listShown
    ? null
    : (cards
        .filter(queuedMessageCardNeedsAttention)
        .map((card) =>
          queuedMessageCardCaption(card, agentName, statedFailures, t, controller.isWorking)
        )
        .find((caption) => caption !== null) ?? null)
  const onQueueScroll = useNativeChatQueueReading(
    listRef,
    moreRef,
    cards,
    newest,
    listShown,
    listFocused,
    setListFocused
  )
  // A folded list has no box to observe, so its changes ask the dock to re-fit.
  useLayoutEffect(() => {
    if (regionRef.current) {
      invalidateNativeChatDockFit(regionRef.current)
    }
  }, [cards.length, editing, rowCap, userOpen, showAll, expanded])
  // Refocus only if focus stayed on the queue; an active prompt card takes priority over the composer.
  const refocusAfter = (action: Promise<unknown>): void =>
    refocusAfterQueueAction(action, queueRef.current ?? regionRef.current, focusComposer)
  const editingId = controller.editor?.messageId
  const wasEditing = useRef(editingId)
  useEffect(() => {
    const closed = wasEditing.current !== undefined && editingId === undefined
    wasEditing.current = editingId
    if (closed) {
      refocusAfter(Promise.resolve())
    }
  })
  // "+N more" goes away when the pane grows or the question closes; focus on it moves into the queue
  // rather than falling to the page. Only a blur from its removal keeps the claim.
  const moreHadFocus = useRef(false)
  useLayoutEffect(() => {
    const active = document.activeElement
    if (!moreHadFocus.current || moreRef.current || (active && active !== document.body)) {
      return
    }
    moreHadFocus.current = false
    const list = listRef.current
    const row = list?.querySelector('li')
    const firstRow =
      row?.querySelector<HTMLElement>('[data-queued-message-send]:not(:disabled)') ??
      row?.querySelector<HTMLElement>('button:not(:disabled)')
    // The first row if the list is showing, else the toggle that opens it.
    ;(listShown && firstRow ? firstRow : foldRef.current)?.focus()
  })
  const leaveList = (event: React.FocusEvent): void => {
    const next = event.relatedTarget
    const staysInList =
      next instanceof Node &&
      (listRef.current?.contains(next) === true || moreRef.current?.contains(next) === true)
    if (!staysInList) {
      setListFocused(false)
    }
  }
  const toggle = (): void => {
    if (fitFolded) {
      // A list the person folded before the dock did opens too, in one activation.
      setUserOpen(true)
      setExpanded(true)
      return
    }
    // Folding hides the focused row; keep focus on the control that folded it.
    if (
      expanded &&
      (listRef.current?.contains(document.activeElement) ||
        moreRef.current === document.activeElement)
    ) {
      foldRef.current?.focus()
    }
    setExpanded(!expanded)
  }
  return (
    <div
      ref={regionRef}
      aria-live="polite"
      data-native-chat-queue=""
      data-composer-tray-item=""
      data-user-open={userOpen || undefined}
      data-editing={editing || undefined}
      data-list-focus={listFocused || undefined}
      className="relative shrink-0"
    >
      {/* One chat-spacing unit, measured so row caps and the short-pane test scale with the chat's text size. */}
      <span ref={unitRef} aria-hidden className="pointer-events-none absolute h-1 w-0" />
      {/* A paused queue holding only agent mail, which the transcript draws, still offers Resume; the
          host never publishes a usage limit's own pause, so a limit alone draws no bar. */}
      <Collapse open={cards.length > 0 || Boolean(pause)}>
        <div
          ref={queueRef}
          data-composer-tray-row=""
          className="@container text-xs text-muted-foreground"
        >
          <NativeChatQueueHeader
            foldRef={foldRef}
            count={cards.length}
            attentionCaption={attentionCaption}
            pause={limit ? null : pause}
            limit={limit}
            limitHeld={limitHeld}
            queuePending={controller.queuePending}
            clearable={clearable && !blocked}
            clearCapable={controller.clearCapable}
            expanded={listShown}
            listId={listId}
            onToggle={toggle}
            onClearAll={() => refocusAfter(controller.clear())}
            resumeHeld={botPaused}
            onResume={() => refocusAfter(controller.resume())}
            sendAll={
              sendAll && !usageLimitHoldsCard(limitHeld, cards[0])
                ? {
                    block: sendAll.block,
                    busy: sendAll.busy,
                    onPress: () => refocusAfter(sendAll.send())
                  }
                : undefined
            }
          />
          {cards.length > 0 ? (
            <Collapse
              open={expanded}
              keepMounted
              // Folded for room unless the person opened it, is editing, or has focus in it.
              className="[[data-native-chat-dock-fit~=queue]_[data-native-chat-queue]:not([data-user-open],[data-editing],[data-list-focus])_&]:hidden!"
            >
              <ul
                ref={listRef}
                onScroll={onQueueScroll}
                id={listId}
                // On touch, keep a control's hold while a row tap reveals its tools.
                onFocus={(event) => {
                  const rowText = event.target instanceof HTMLLIElement
                  if (!rowText || !window.matchMedia('(hover: none)').matches) {
                    setListFocused(!rowText)
                  }
                }}
                onBlur={leaveList}
                aria-label={t('components.native-chat.queuedMessages.listLabel', 'Queued messages')}
                className={cn(
                  'scrollbar-sleek overflow-y-auto px-1.5 pb-1.5',
                  editing ? 'max-h-72' : 'max-h-40'
                )}
              >
                <NativeChatQueuedMessageRows
                  cards={shownCards}
                  allCards={cards}
                  reorder={
                    blocked || controller.editor || controller.queuePending === 'sendAll'
                      ? undefined
                      : controller.reorder
                  }
                  renderCard={(card, drag) => (
                    <NativeChatQueuedMessageCard
                      key={card.messageId}
                      card={card}
                      drag={drag}
                      chatWorktreeId={chatWorktreeId}
                      agentName={agentName}
                      statedFailures={statedFailures}
                      showsSteerShortcut={card === steerableHead}
                      agentWorking={controller.isWorking}
                      steerInterrupts={controller.steerInterrupts}
                      steerHeld={steerHeld || usageLimitHoldsCard(limitHeld, card, retrySwitches)}
                      hideSwitchBadge={hideSwitchBadge}
                      pending={controller.pending(card.messageId)}
                      stopCommands={
                        controller.commandStop?.messageId === card.messageId
                          ? { stop: controller.commandStop, refocusAfter }
                          : undefined
                      }
                      onSteer={() => refocusAfter(controller.steer(card.messageId))}
                      onDelete={() => refocusAfter(controller.remove(card.messageId))}
                      onEdit={
                        controller.editCapable
                          ? () => void controller.edit(card.messageId)
                          : undefined
                      }
                      editor={
                        controller.editor?.messageId === card.messageId
                          ? controller.editor
                          : undefined
                      }
                      editAttachTo={editAttachTo}
                      editDisabled={
                        controller.editor !== undefined || controller.queuePending === 'sendAll'
                      }
                    />
                  )}
                />
              </ul>
              {offersMore ? (
                <button
                  type="button"
                  ref={moreRef}
                  aria-controls={listId}
                  aria-expanded={showAll}
                  // Part of the list for focus: expanding must not let the dock fold it away under the toggle.
                  onFocus={() => {
                    moreHadFocus.current = true
                    setListFocused(true)
                  }}
                  onBlur={(event) => {
                    const button = event.currentTarget
                    if (event.relatedTarget) {
                      moreHadFocus.current = false
                    } else {
                      // Focus left the window or went nowhere while the button stays: the claim ends
                      // (a return refocuses and claims again). Only the button's removal keeps it.
                      queueMicrotask(() => {
                        if (button.isConnected) {
                          moreHadFocus.current = false
                        }
                      })
                    }
                    leaveList(event)
                  }}
                  onClick={() => {
                    if (showAll) {
                      focusBeforeCapping(rowCap)
                    }
                    setShowAll(!showAll)
                  }}
                  className="mx-1 mb-1 shrink-0 rounded-md px-1.5 py-1 text-left text-xs font-medium text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:outline-[1.5px] focus-visible:outline-foreground/45"
                >
                  {showAll
                    ? t('components.native-chat.queuedMessages.showLessRows', 'Show less')
                    : t('components.native-chat.queuedMessages.moreRows', '+{{value0}} more', {
                        value0: hiddenCount
                      })}
                </button>
              ) : null}
            </Collapse>
          ) : null}
        </div>
      </Collapse>
    </div>
  )
}

function useNativeChatQueueReading(
  listRef: React.RefObject<HTMLUListElement | null>,
  moreRef: React.RefObject<HTMLButtonElement | null>,
  cards: StructuredAgentSessionQueuedMessagesController['cards'],
  newest: StructuredAgentSessionQueuedMessagesController['cards'][number] | undefined,
  listShown: boolean,
  listFocused: boolean,
  setListFocused: (focused: boolean) => void
) {
  const hasCards = cards.length > 0
  const newestIsPersons = newest !== undefined && !newest.from
  const readingQueue = useRef(false)
  const shownIds = useRef<ReadonlySet<string> | null>(null)
  // Before paint, so the new card never shows a frame before the scroll.
  useLayoutEffect(() => {
    const appended =
      shownIds.current !== null &&
      shownIds.current.size > 0 &&
      newest !== undefined &&
      !shownIds.current.has(newest.messageId)
    shownIds.current = new Set(cards.map((card) => card.messageId))
    const list = listRef.current
    const focused =
      listFocused &&
      Boolean(
        list?.contains(document.activeElement) || moreRef.current?.contains(document.activeElement)
      )
    if (listFocused && !focused) {
      setListFocused(false)
    }
    if (
      !listShown ||
      !cards.length ||
      (!appended && list && list.scrollHeight <= list.clientHeight + 1)
    ) {
      readingQueue.current = false
    }
    if (appended && newestIsPersons && listRef.current && !readingQueue.current && !focused) {
      listRef.current.scrollTop = listRef.current.scrollHeight
    }
  }, [cards, newest, newestIsPersons, listFocused, listShown, listRef, moreRef, setListFocused])
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list || !listShown || typeof ResizeObserver === 'undefined') {
      return
    }
    let height = list.clientHeight
    const observer = new ResizeObserver(() => {
      if (height !== list.clientHeight && list.scrollHeight <= list.clientHeight + 1) {
        readingQueue.current = false
      }
      height = list.clientHeight
    })
    observer.observe(list)
    return () => observer.disconnect()
  }, [listShown, listRef, hasCards])
  return useCallback(({ currentTarget }: React.UIEvent<HTMLUListElement>) => {
    readingQueue.current =
      currentTarget.scrollHeight - currentTarget.clientHeight - currentTarget.scrollTop > 1
  }, [])
}
