import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  selectNativeChatRailTicks,
  type NativeChatRailItem
} from './native-chat-message-rail-items'
import { nativeChatRailItemLabel } from './native-chat-rail-item-label'
import { filterNativeChatRailItems } from './native-chat-rail-filter'
import { NativeChatRailControls, NativeChatRailWheel } from './NativeChatRailWheel'
import { railWheelHeight, railWheelY } from './native-chat-rail-wheel'
import { NativeChatRailPreview, railSearchCenter } from './NativeChatRailPreview'
import { railKeyStep, useNativeChatRailInput } from './use-native-chat-rail-input'
import type { NativeChatMessageRailState } from './use-native-chat-message-rail'
import { useNativeChatTranscriptInteractive } from '../../conversation/projection/NativeChatContextClearFade'

type Preview = {
  id: string
  slot: number
  fromHover?: boolean
  /** The ticks when shown, held so a new prompt can't change the one under a still pointer. */
  ticks: readonly (string | undefined)[]
  travel: number | null
  reply: string
}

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
  const previewOnHover = useAppStoreKey('settings', (s) => s?.nativeChatMessageRailHover !== false)
  const { items, focusId, onPreview, previewId } = rail
  const interactive = useNativeChatTranscriptInteractive()
  const enabled = rail.visible && listEnabled && interactive
  const railRef = useRef<HTMLDivElement | null>(null)
  const focusRequest = useRef<string | null>(null)
  const marksRef = useRef<HTMLDivElement | null>(null)
  const [target, setTarget] = useState<Preview | null>(null)
  const [search, setSearch] = useState<{
    openerId: string
    query: string
    selectedId: string
    keyboard: boolean
  } | null>(null)
  const openerId = search?.openerId ?? null
  const query = search?.query.trim() ?? ''
  const matches = useMemo(
    () => (query ? filterNativeChatRailItems(items, query) : null),
    [items, query]
  )
  const results = useMemo(() => matches?.map(({ item }) => item) ?? items, [items, matches])
  const panelId = useId()
  const positions = useMemo(() => new Map(items.map((item, index) => [item.id, index])), [items])
  const resultIndex = useMemo(() => {
    if (!search || !results.length) {
      return -1
    }
    const from = positions.get(search.selectedId) ?? 0
    if (!matches) {
      return from
    }
    // Keep the reader near the prompt that opened search as the matches narrow.
    const next = results.findIndex((item) => positions.get(item.id)! >= from)
    return next === -1 ? results.length - 1 : next
  }, [search, positions, results, matches])
  const resultId = results[resultIndex]?.id ?? null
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
    (previewOnHover || !target.fromHover) &&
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
  const canHover = enabled && previewOnHover && !search
  const previewIndex = search ? resultIndex : index
  const searchAnchorId = rail.activeId ?? items.at(-1)?.id ?? target?.id ?? null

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

  const show = (next: Omit<Preview, 'ticks' | 'reply'>): void => {
    cancelHover()
    if (!enabled || openerId) {
      return
    }
    setTarget({ ...next, ticks: ticks.map((tick) => tick?.id), reply: '' })
    onPreview(next.id)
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
  const startSearch = (id: string, keyboard: boolean): void => {
    resetWheel()
    setSearch({ openerId: id, query: '', selectedId: id, keyboard })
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
      show({ id: item.id, slot: target.slot, travel: (target.travel ?? 0) + next - index })
    }
  }
  const { resetWheel, stepTo, browse, cancelHover, hoverTick } = useNativeChatRailInput({
    railRef,
    marksRef,
    canHover,
    previewId,
    ticks,
    open,
    index: expanded ? previewIndex : null,
    count: results.length,
    pageSize: ticks.length,
    move,
    onHoverOpen: (item, slot) => show({ id: item.id, slot, travel: null, fromHover: true })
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
  const pick = (item: NativeChatRailItem): void => {
    if (search) {
      returnToRail()
    } else {
      close()
    }
    onSelect(item)
  }

  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 [container-type:size]"
      onPointerLeave={close}
      onWheel={expanded ? browse : cancelHover}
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
        style={search ? { top: railSearchCenter(items.length, results.length) } : undefined}
        className={cn(
          'pointer-events-auto absolute top-1/2 right-2.5 z-30 flex w-6 -translate-y-1/2 flex-col',
          search &&
            'motion-safe:transition-[top,height] motion-safe:duration-200 motion-safe:ease-out'
        )}
      >
        {previewIndex != null && (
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
        {(hiddenOpener ? [...ticks, hiddenOpener] : ticks).map((item, slot) => {
          const hidden = slot >= ticks.length
          const height = hidden
            ? undefined
            : railWheelY(slot + 1, ticks.length) - railWheelY(slot, ticks.length)
          if (!item) {
            return <div key={`gap-${slot}`} style={{ height }} />
          }
          const tabStop = item.id === tabId
          const itemIndex = positions.get(item.id) ?? 0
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
                  index: itemIndex + 1,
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
                if (canHover && event.pointerType !== 'touch' && item.id !== previewId) {
                  if (!open) {
                    hoverTick(item.id, event.buttons !== 0)
                    return
                  }
                  resetWheel()
                  show({ id: item.id, slot, travel: target.travel, fromHover: true })
                }
              }}
              onWheel={(event) => {
                if (!previewOnHover && !expanded && enabled) {
                  browse(event, {
                    index: itemIndex,
                    preview: (next) => show({ id: items[next].id, slot, travel: next - itemIndex })
                  })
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
                  show({ id: item.id, slot, travel: null })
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
              <span
                aria-hidden
                className={cn(
                  'h-[2px] rounded-full bg-foreground transition-[width,opacity] duration-150 ease-out motion-reduce:transition-none',
                  item.id !== litId ? 'w-2 opacity-0' : expanded ? 'w-5' : 'w-2.5 opacity-30',
                  open && target.travel !== null && 'transition-none'
                )}
              />
            </button>
          )
        })}
        <NativeChatRailWheel
          marksRef={marksRef}
          expanded={expanded}
          selected={litId}
          ticks={ticks}
          pendingId={pendingId}
          travel={target?.travel ?? 0}
        />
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
