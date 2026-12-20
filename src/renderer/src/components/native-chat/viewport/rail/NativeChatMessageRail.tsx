import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import {
  selectNativeChatRailTicks,
  type NativeChatRailItem
} from './native-chat-message-rail-items'
import { nativeChatRailItemLabel } from './native-chat-rail-item-label'
import { NativeChatRailMessagePanel } from './NativeChatRailMessagePanel'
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
  const listRef = useRef<HTMLDivElement | null>(null)
  const focusRequest = useRef<string | null>(null)
  const marksRef = useRef<HTMLDivElement | null>(null)
  const wheel = useRef({ delta: 0, timer: 0 })
  useLayoutEffect(() => {
    const input = wheel.current
    return () => window.clearTimeout(input.timer)
  }, [])
  const [target, setTarget] = useState<Preview | null>(null)
  const [openerId, setOpenerId] = useState<string | null>(null)
  const panelId = useId()
  const positions = useMemo(() => new Map(items.map((item, index) => [item.id, index])), [items])
  const overview = useMemo(
    () =>
      selectNativeChatRailTicks({
        items,
        keepIds: [rail.activeId, openerId, focusId, pendingId],
        maxTicks: rail.maxTicks
      }),
    [items, rail.activeId, openerId, focusId, pendingId, rail.maxTicks]
  )
  const index = target && positions.get(target.id)
  const open =
    enabled &&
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
  const litId = open ? target.id : rail.activeId
  const expanded = open || openerId !== null

  useLayoutEffect(() => {
    if (openerId && (!enabled || !positions.has(openerId))) {
      setOpenerId(null)
    }
    if (previewId && !open) {
      onPreview(null)
    }
  }, [enabled, openerId, positions, previewId, open, onPreview])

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
  const pick = (item: NativeChatRailItem): void => {
    close()
    setOpenerId(null)
    onSelect(item)
  }
  const search = (id: string): void => {
    close()
    setOpenerId(id)
  }
  const returnToRail = (): void => {
    // Restore focus while the opener is still pinned in the sampled overview.
    railRef.current
      ?.querySelector<HTMLButtonElement>('button[tabindex="0"]')
      ?.focus({ preventScroll: true })
    setOpenerId(null)
  }

  const browse = (event: React.WheelEvent): void => {
    if (event.ctrlKey || !event.deltaY) {
      return
    }
    const scale =
      event.deltaMode === 1
        ? WHEEL_STEP_PX / 3
        : event.deltaMode === 2
          ? (listRef.current?.clientHeight ?? WHEEL_STEP_PX * ticks.length)
          : 1
    const delta = event.deltaY * scale
    if (listRef.current) {
      listRef.current.scrollTop += delta
      return
    }
    if (!open) {
      return
    }
    // Let small trackpad deltas move the marks between prompts, then settle on the nearest one.
    const input = wheel.current
    window.clearTimeout(input.timer)
    const position = Math.max(
      0,
      Math.min(items.length - 1, index + input.delta + delta / WHEEL_STEP_PX)
    )
    const next = Math.round(position)
    input.delta = position - next
    marksRef.current?.style.setProperty('--rail-fraction', String(input.delta))
    input.timer = window.setTimeout(resetWheel, 100)
    if (next !== index) {
      show(items[next]!, target.slot, (target.travel ?? 0) + next - index)
    }
  }
  return (
    <>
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
              search(tabId)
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
          className="pointer-events-auto absolute top-1/2 right-2.5 flex w-6 -translate-y-1/2 flex-col"
        >
          {target && index != null && (
            <NativeChatRailControls
              open={open}
              index={index}
              total={items.length}
              onSearch={() => search(target.id)}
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
                  if (event.pointerType !== 'touch' && item.id !== previewId) {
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
        {target && index != null && enabled && !openerId && (
          <NativeChatRailPreview
            items={items}
            index={index}
            open={open}
            offset={
              railWheelY(target.slot + 0.5, overview.length) - railWheelHeight(overview.length) / 2
            }
            reply={open ? rail.previewReply : target.reply}
            onPick={pick}
          />
        )}
      </div>
      {enabled && openerId && (
        <NativeChatRailMessagePanel
          listRef={listRef}
          panelId={panelId}
          items={items}
          positions={positions}
          activeId={rail.activeId}
          initialId={openerId}
          onPick={(id) => {
            const item = items[positions.get(id) ?? -1]
            if (item) {
              returnToRail()
              onSelect(item)
            }
          }}
          onEscape={returnToRail}
          onFocusLeave={() => setOpenerId(null)}
        />
      )}
    </>
  )
})
