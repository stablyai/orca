import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { NativeChatRailIndex } from './NativeChatRailIndex'
import { useNativeChatRailList } from './use-native-chat-rail-list'
import { useNativeChatRailSetting } from './use-native-chat-rail-setting'
import {
  selectNativeChatRailTicks,
  type NativeChatRailItem
} from './native-chat-message-rail-items'
import { nativeChatRailItemLabel } from './native-chat-rail-item-label'
import {
  NativeChatRailControls,
  NativeChatRailMark,
  NativeChatRailWheel
} from './NativeChatRailWheel'
import { railWheelHeight, railWheelY } from './native-chat-rail-wheel'
import { NativeChatRailPreview, railSearchCenter } from './NativeChatRailPreview'
import { railKeyStep, useNativeChatRailInput } from './use-native-chat-rail-input'
import type { NativeChatMessageRailState } from './use-native-chat-message-rail'
import { useNativeChatTranscriptInteractive } from '../../conversation/projection/NativeChatContextClearFade'

type Preview = {
  id: string
  slot: number
  /** The ticks when shown, held so a new prompt can't change the one under a still pointer. */
  ticks: readonly (string | undefined)[]
  travel: number | null
  reply: string
}

const NO_TICKS: readonly (NativeChatRailItem | undefined)[] = []

export const NativeChatMessageRail = memo(function NativeChatMessageRail({
  rail,
  onSelect,
  pendingId = null,
  listEnabled = true
}: {
  rail: NativeChatMessageRailState
  onSelect: (item: NativeChatRailItem) => void
  pendingId?: string | null
  listEnabled?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  useUiLanguageRevision()
  const { items, focusId, onPreview, previewId } = rail
  const railStyle = useNativeChatRailSetting('railStyle')
  const isIndex = railStyle === 'index'
  const isDots = railStyle === 'dots'
  const interactive = useNativeChatTranscriptInteractive()
  const enabled = rail.visible && listEnabled && interactive
  const rootRef = useRef<HTMLDivElement | null>(null)
  const railRef = useRef<HTMLDivElement | null>(null)
  const focusRequest = useRef<string | null>(null)
  const marksRef = useRef<HTMLDivElement | null>(null)
  const [target, setTarget] = useState<Preview | null>(null)
  const panelId = useId()
  const {
    search,
    setSearch,
    openList,
    openerId,
    matches,
    results,
    positions,
    resultIndex,
    resultId
  } = useNativeChatRailList(items)
  const overview = useMemo(
    () =>
      selectNativeChatRailTicks({
        items: results,
        keepIds: openerId ? [resultId, openerId] : [rail.activeId, focusId, pendingId],
        maxTicks: rail.maxTicks
      }),
    [results, rail.activeId, openerId, resultId, focusId, pendingId, rail.maxTicks]
  )
  const index = target && positions.get(target.id)
  const slots: readonly (NativeChatRailItem | undefined)[] =
    target && target.ticks.length <= rail.maxTicks
      ? target.ticks.map((id) => (id === undefined ? undefined : items[positions.get(id) ?? -1]))
      : overview
  const open =
    enabled &&
    !search &&
    target !== null &&
    previewId === target.id &&
    index != null &&
    target.slot < slots.length
  // The overview samples the thread. Once wheeling, every adjacent tick is one prompt away.
  const ticks = !open
    ? overview
    : target.travel === null
      ? slots
      : slots.map((_, slot) => items[index + slot - target.slot])
  // Keep the original button for focus restoration even when it falls outside the results.
  const hiddenOpener =
    openerId && !ticks.some((item) => item?.id === openerId)
      ? items[positions.get(openerId) ?? -1]
      : undefined
  const tabId =
    openerId ??
    [focusId, rail.activeId].find((id) => ticks.some((item) => item?.id === id)) ??
    (open ? target.id : ticks.find(Boolean)?.id)
  const litId = open ? target.id : (resultId ?? openerId ?? rail.activeId)
  const expanded = open || openerId !== null
  const previewIndex = search ? resultIndex : index
  const searchAnchorId = rail.activeId ?? items.at(-1)?.id ?? target?.id ?? null
  const shownTicks = isIndex ? NO_TICKS : hiddenOpener ? [...ticks, hiddenOpener] : ticks

  if (openerId && (!enabled || !positions.has(openerId))) {
    setSearch(null)
  }

  useLayoutEffect(() => {
    if (!open && previewId !== resultId) {
      onPreview(resultId)
    }
  }, [previewId, open, onPreview, resultId])

  useLayoutEffect(() => {
    const id = focusRequest.current
    if (!id) {
      return
    }
    const tick = Array.from(railRef.current?.querySelectorAll('button') ?? []).find(
      (button) => button.dataset.nativeChatRailTick === id
    )
    if (tick) {
      focusRequest.current = null
      tick.focus({ preventScroll: true })
    }
  }, [ticks, focusId])

  const show = (item: NativeChatRailItem, slot: number, travel: number | null): void => {
    cancelHover()
    if (!enabled || openerId) {
      return
    }
    setTarget({ id: item.id, slot, ticks: ticks.map((tick) => tick?.id), travel, reply: '' })
    onPreview(item.id)
  }
  const close = (): void => {
    cancelHover()
    if (!open) {
      return
    }
    resetWheel()
    setTarget({ ...target, reply: rail.previewReply })
    onPreview(null)
  }
  const startSearch = (id: string, keyboard: boolean, hover = false): void => {
    resetWheel()
    openList(id, keyboard, hover)
  }
  const move = (next: number): void => {
    const item = results[next]
    if (!item) {
      return
    }
    if (search) {
      setSearch((current) => current && { ...current, selectedId: item.id })
      onPreview(item.id)
    } else if (open) {
      if (railRef.current?.contains(document.activeElement)) {
        focusRequest.current = item.id
        rail.onFocusItem(item.id)
      }
      show(item, target.slot, (target.travel ?? 0) + next - index)
    }
  }
  const { resetWheel, stepTo, browse, cancelHover, hoverTick } = useNativeChatRailInput({
    railRef,
    marksRef,
    enabled,
    openerId,
    previewId,
    ticks,
    open,
    index: expanded ? previewIndex : null,
    count: results.length,
    pageSize: ticks.length,
    move,
    onHoverOpen: (item, slot) =>
      isIndex ? startSearch(item.id, false, true) : show(item, slot, null)
  })

  if (!rail.visible) {
    return null
  }

  const endSearch = (): void => {
    resetWheel()
    setSearch(null)
    setTarget(null)
    onPreview(null)
  }
  const returnToRail = (): void => {
    // Restore focus while the opener is still pinned in the sampled overview.
    railRef.current
      ?.querySelector<HTMLButtonElement>('button[tabindex="0"]')
      ?.focus({ preventScroll: true })
    endSearch()
  }
  // A list that a resting pointer opened never had the focus, unless its filter was clicked.
  const isPeeking = (): boolean =>
    search?.hover === true && !rootRef.current?.contains(document.activeElement)
  const pick = (item: NativeChatRailItem): void => {
    if (isPeeking()) {
      endSearch()
    } else if (search) {
      returnToRail()
    } else {
      close()
    }
    onSelect(item)
  }

  return (
    <div
      ref={rootRef}
      className="pointer-events-none absolute inset-0 z-10 [container-type:size]"
      onPointerLeave={() => (isPeeking() ? endSearch() : close())}
      onWheel={browse}
    >
      <div
        ref={railRef}
        role="toolbar"
        data-native-chat-rail
        aria-label={t('components.native-chat.railLabel', 'Your messages')}
        aria-orientation="vertical"
        onPointerDown={cancelHover}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            rail.onFocusItem(null)
            close()
          }
        }}
        onKeyDown={(event) => {
          if (event.defaultPrevented || !tabId) {
            return
          }
          if (event.key === 'Escape') {
            cancelHover()
          }
          if (event.key === 'Escape' && open) {
            event.preventDefault()
            event.stopPropagation()
            close()
            return
          }
          if (
            event.altKey &&
            event.key === 'ArrowDown' &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey &&
            enabled
          ) {
            event.preventDefault()
            startSearch(tabId, true)
            return
          }
          if (isIndex) {
            return
          }
          if (open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            event.stopPropagation()
            stepTo(index + (event.key === 'ArrowDown' ? 1 : -1))
            return
          }
          const next = railKeyStep(event.key, positions.get(tabId) ?? 0, items.length)
          if (next === null) {
            return
          }
          event.preventDefault()
          const item = items[next]
          if (item) {
            close()
            focusRequest.current = item.id
            rail.onFocusItem(item.id)
          }
        }}
        style={
          search && !isIndex ? { top: railSearchCenter(items.length, results.length) } : undefined
        }
        className={cn(
          'pointer-events-auto absolute top-1/2 right-2.5 z-30 flex w-6 -translate-y-1/2 flex-col',
          search &&
            'motion-safe:transition-[top,height] motion-safe:duration-200 motion-safe:ease-out'
        )}
      >
        {!isIndex && previewIndex != null && (
          <NativeChatRailControls
            open={expanded}
            index={previewIndex}
            total={results.length}
            onSearch={
              !search && target && searchAnchorId
                ? () => startSearch(searchAnchorId, false)
                : undefined
            }
          />
        )}
        {isIndex && searchAnchorId && (
          <NativeChatRailIndex
            position={(positions.get(resultId ?? searchAnchorId) ?? 0) + 1}
            total={items.length}
            listId={search && panelId}
            onHover={(pressed) => hoverTick(searchAnchorId, pressed)}
            onOpen={() => startSearch(searchAnchorId, false)}
          />
        )}
        {shownTicks.map((item, slot) => {
          const hidden = slot >= ticks.length
          const height = hidden
            ? undefined
            : railWheelY(slot + 1, ticks.length) - railWheelY(slot, ticks.length)
          if (!item) {
            return <div key={`gap-${slot}`} style={{ height }} />
          }
          const tabStop = item.id === tabId
          return (
            <button
              key={item.id}
              type="button"
              data-native-chat-rail-tick={hidden ? undefined : item.id}
              tabIndex={tabStop ? 0 : -1}
              aria-label={t(
                'components.native-chat.railTickLabel',
                'Message {{index}} of {{count}}: {{text}}',
                {
                  index: (positions.get(item.id) ?? 0) + 1,
                  count: items.length,
                  text: nativeChatRailItemLabel(item, t)
                }
              )}
              aria-expanded={tabStop ? openerId !== null : undefined}
              aria-controls={tabStop && openerId ? panelId : undefined}
              aria-keyshortcuts={tabStop ? 'Alt+ArrowDown' : undefined}
              aria-current={item.id === rail.activeId ? 'true' : undefined}
              aria-busy={item.id === pendingId || undefined}
              onPointerMove={(event) => {
                if (!search && event.pointerType !== 'touch' && item.id !== previewId) {
                  if (!open) {
                    hoverTick(item.id, event.buttons !== 0)
                    return
                  }
                  resetWheel()
                  show(item, slot, open ? target.travel : null)
                }
              }}
              onMouseDown={(event) => event.preventDefault()}
              onFocus={(event) => {
                rail.onFocusItem(item.id)
                if (
                  event.currentTarget.matches(':focus-visible') &&
                  !openerId &&
                  item.id !== previewId
                ) {
                  show(item, slot, null)
                }
              }}
              onClick={() => pick(item)}
              style={{ height }}
              className={
                hidden
                  ? 'sr-only'
                  : 'flex w-full shrink-0 cursor-pointer items-center justify-center rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
              }
            >
              <NativeChatRailMark
                dots={isDots}
                lit={item.id === litId}
                expanded={expanded}
                still={open && target.travel !== null}
              />
            </button>
          )
        })}
        {!isIndex && (
          <NativeChatRailWheel
            marksRef={marksRef}
            dots={isDots}
            expanded={expanded}
            selected={litId}
            ticks={ticks}
            pendingId={pendingId}
            travel={target?.travel ?? 0}
          />
        )}
      </div>
      {enabled && previewIndex != null && (
        <NativeChatRailPreview
          items={results}
          index={previewIndex}
          open={expanded}
          offset={
            target && !search
              ? railWheelY(target.slot + 0.5, slots.length) - railWheelHeight(slots.length) / 2
              : 0
          }
          reply={expanded ? rail.previewReply : (target?.reply ?? '')}
          onPick={pick}
          matches={matches}
          search={
            search && {
              panelId,
              query: search.query,
              keyboard: search.keyboard,
              hover: search.hover,
              positions,
              onQuery: (query) => {
                resetWheel()
                setSearch({ ...search, query, selectedId: search.openerId })
              },
              onMove: stepTo,
              onArrow: (next) => {
                setSearch((current) => current && { ...current, keyboard: true })
                stepTo(next)
              },
              onClose: returnToRail,
              onFocusLeave: endSearch
            }
          }
        />
      )}
    </div>
  )
})
