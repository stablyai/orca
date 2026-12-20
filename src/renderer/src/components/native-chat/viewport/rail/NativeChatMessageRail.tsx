import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import {
  selectNativeChatRailTicks,
  type NativeChatRailItem
} from './native-chat-message-rail-items'
import { nativeChatRailItemLabel } from './native-chat-rail-item-label'
import { filterNativeChatRailItems } from './native-chat-rail-filter'
import { NativeChatRailControls, NativeChatRailWheel } from './NativeChatRailWheel'
import { railWheelHeight, railWheelY } from './native-chat-rail-wheel'
import { NativeChatRailPreview } from './NativeChatRailPreview'
import type { NativeChatMessageRailState } from './use-native-chat-message-rail'
import { useNativeChatTranscriptInteractive } from '../../conversation/projection/NativeChatContextClearFade'

const WHEEL_STEP_PX = 48

type Preview = { id: string; slot: number; travel: number | null; reply: string }

function railKeyStep(key: string, index: number, count: number): number | null {
  if (key === 'ArrowDown') {
    return index + 1
  }
  if (key === 'ArrowUp') {
    return index - 1
  }
  if (key === 'Home') {
    return 0
  }
  return key === 'End' ? count - 1 : null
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
  const { items, focusId, onPreview, previewId } = rail
  const interactive = useNativeChatTranscriptInteractive()
  const enabled = rail.visible && listEnabled && interactive
  const railRef = useRef<HTMLDivElement | null>(null)
  const focusRequest = useRef<string | null>(null)
  const marksRef = useRef<HTMLDivElement | null>(null)
  const wheel = useRef({ delta: 0, timer: 0 })
  useLayoutEffect(() => {
    const input = wheel.current
    return () => window.clearTimeout(input.timer)
  }, [])
  const [target, setTarget] = useState<Preview | null>(null)
  const [search, setSearch] = useState<{
    openerId: string
    query: string
    selectedId: string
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
        items,
        keepIds: [rail.activeId, openerId, resultId, focusId, pendingId],
        maxTicks: rail.maxTicks
      }),
    [items, rail.activeId, openerId, resultId, focusId, pendingId, rail.maxTicks]
  )
  const index = target && positions.get(target.id)
  const open =
    enabled &&
    !search &&
    target !== null &&
    previewId === target.id &&
    index != null &&
    target.slot < overview.length
  // The overview samples the thread. Once wheeling, every adjacent tick is one prompt away.
  const ticks =
    open && target.travel !== null
      ? overview.map((_, slot) => items[index + slot - target.slot])
      : overview
  const tabId =
    [openerId, focusId, rail.activeId].find((id) => ticks.some((item) => item?.id === id)) ??
    (open ? target.id : ticks.find(Boolean)?.id)
  const litId = open ? target.id : (resultId ?? openerId ?? rail.activeId)
  const railIndex = search ? positions.get(resultId ?? search.openerId) : index
  const expanded = open || openerId !== null
  const previewIndex = search ? resultIndex : index

  useLayoutEffect(() => {
    if (openerId && (!enabled || !positions.has(openerId))) {
      setSearch(null)
    }
    if (!open && previewId !== resultId) {
      onPreview(resultId)
    }
  }, [enabled, openerId, positions, previewId, open, onPreview, resultId])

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

  if (!rail.visible) {
    return null
  }

  const resetWheel = (): void => {
    window.clearTimeout(wheel.current.timer)
    wheel.current.delta = 0
    marksRef.current?.style.removeProperty('--rail-fraction')
  }
  const show = (item: NativeChatRailItem, slot: number, travel: number | null): void => {
    if (!enabled || openerId) {
      return
    }
    setTarget({ id: item.id, slot, travel, reply: '' })
    onPreview(item.id)
  }
  const close = (): void => {
    if (!open) {
      return
    }
    resetWheel()
    setTarget({ ...target, reply: rail.previewReply })
    onPreview(null)
  }
  const startSearch = (id: string): void => {
    resetWheel()
    setSearch({ openerId: id, query: '', selectedId: id })
  }
  const move = (next: number): void => {
    const item = results[next]
    if (!item) {
      return
    }
    if (search) {
      setSearch({ ...search, selectedId: item.id })
      onPreview(item.id)
    } else if (open) {
      show(item, target.slot, (target.travel ?? 0) + next - index)
    }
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

  const browse = (event: React.WheelEvent): void => {
    if (event.ctrlKey || !event.deltaY || !expanded || !results.length) {
      return
    }
    const scale =
      event.deltaMode === 1
        ? WHEEL_STEP_PX / 3
        : event.deltaMode === 2
          ? WHEEL_STEP_PX * ticks.length
          : 1
    const delta = event.deltaY * scale
    const current = open ? index : resultIndex
    // Let small trackpad deltas move the marks between prompts, then settle on the nearest one.
    const input = wheel.current
    window.clearTimeout(input.timer)
    const position = Math.max(
      0,
      Math.min(results.length - 1, current + input.delta + delta / WHEEL_STEP_PX)
    )
    const next = Math.round(position)
    input.delta = position - next
    if (open) {
      marksRef.current?.style.setProperty('--rail-fraction', String(input.delta))
    }
    input.timer = window.setTimeout(resetWheel, 100)
    if (next !== current) {
      move(next)
    }
  }
  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 [container-type:size]"
      onPointerLeave={close}
      onWheel={browse}
    >
      <div
        ref={railRef}
        role="toolbar"
        data-native-chat-rail
        aria-label={t('components.native-chat.railLabel', 'Your messages')}
        aria-orientation="vertical"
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
            startSearch(tabId)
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
        className="pointer-events-auto absolute top-1/2 right-2.5 z-30 flex w-6 -translate-y-1/2 flex-col"
      >
        {railIndex != null && (
          <NativeChatRailControls
            open={expanded}
            index={railIndex}
            total={items.length}
            onSearch={!search && target ? () => startSearch(target.id) : undefined}
          />
        )}
        {ticks.map((item, slot) => {
          const height = railWheelY(slot + 1, ticks.length) - railWheelY(slot, ticks.length)
          if (!item) {
            return <div key={`gap-${slot}`} style={{ height }} />
          }
          const tabStop = item.id === tabId
          return (
            <button
              key={item.id}
              type="button"
              data-native-chat-rail-tick={item.id}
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
                  resetWheel()
                  show(item, slot, open ? target.travel : null)
                }
              }}
              onMouseDown={(event) => event.preventDefault()}
              onFocus={(event) => {
                rail.onFocusItem(item.id)
                if (event.currentTarget.matches(':focus-visible') && !openerId) {
                  show(item, slot, null)
                }
              }}
              onClick={() => pick(item)}
              style={{ height }}
              className="flex w-full shrink-0 cursor-pointer items-center justify-center rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
            target
              ? railWheelY(target.slot + 0.5, overview.length) -
                railWheelHeight(overview.length) / 2
              : 0
          }
          reply={expanded ? rail.previewReply : (target?.reply ?? '')}
          onPick={pick}
          matches={matches}
          search={
            search && {
              panelId,
              query: search.query,
              total: items.length,
              onQuery: (query) => {
                resetWheel()
                setSearch({ ...search, query, selectedId: search.openerId })
              },
              onMove: move,
              onClose: returnToRail,
              onFocusLeave: endSearch
            }
          }
        />
      )}
    </div>
  )
})
