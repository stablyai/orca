import { useEffect, useRef, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { FileText, GitCompare, GitGraph, Globe2, MessageSquare, TerminalSquare } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '@/store/index'
import { getEffectiveKeybindingsForAction } from '../../../../../shared/keybindings/effective'
import { formatKeybindingList } from '../../../../../shared/keybindings/formatting'
import type { RecentTabSwitcherItem } from './recent-tab-switching'

export function TabSwitcherIcon({ item }: { item: RecentTabSwitcherItem }): React.JSX.Element {
  const className = 'size-3.5 shrink-0 text-muted-foreground'
  if (item.type === 'terminal') {
    return <TerminalSquare className={className} />
  }
  if (item.type === 'browser') {
    return <Globe2 className={className} />
  }
  if (item.type === 'agent-session' || item.contentType === 'agent-session') {
    return <MessageSquare className={className} />
  }
  if (item.contentType === 'git-graph') {
    return <GitGraph className={className} />
  }
  if (
    item.contentType === 'diff' ||
    item.contentType === 'conflict-review' ||
    item.contentType === 'check-details'
  ) {
    return <GitCompare className={className} />
  }
  return <FileText className={className} />
}

export function tabSwitcherTypeLabel(item: RecentTabSwitcherItem): string {
  if (item.type === 'terminal') {
    return 'Terminal'
  }
  if (item.type === 'browser') {
    return 'Browser'
  }
  if (item.type === 'agent-session' || item.contentType === 'agent-session') {
    return 'Chat'
  }
  if (item.contentType === 'git-graph') {
    return 'Git'
  }
  if (
    item.contentType === 'diff' ||
    item.contentType === 'conflict-review' ||
    item.contentType === 'check-details'
  ) {
    return 'Diff'
  }
  return 'File'
}

export function getSwitchTabShortcutLabel(): string {
  const platform = getShortcutPlatform()
  const bindings = getEffectiveKeybindingsForAction(
    'tab.previousRecent',
    platform,
    useAppStore.getState().keybindings
  )
  return (
    formatKeybindingList(bindings.slice(0, 1), platform) ||
    (platform === 'darwin' ? '⌃⇥' : 'Ctrl+Tab')
  )
}

export type PointerTracker = { current: { x: number; y: number } | null }

export function didPointerMove(tracker: PointerTracker, event: PointerEvent): boolean {
  if (event.pointerType !== 'mouse') {
    return false
  }
  const prev = tracker.current
  tracker.current = { x: event.clientX, y: event.clientY }
  return prev !== null && (prev.x !== event.clientX || prev.y !== event.clientY)
}

export function TabSwitcherRow({
  item,
  selected,
  isActive,
  pointerTracker,
  onHover,
  onSelect
}: {
  item: RecentTabSwitcherItem
  selected: boolean
  isActive?: boolean
  pointerTracker: PointerTracker
  onHover: () => void
  onSelect: () => void
}): React.JSX.Element {
  const rowRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (selected) {
      rowRef.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [selected])

  return (
    <button
      ref={rowRef}
      type="button"
      role="option"
      aria-selected={selected}
      onPointerMove={(event) => {
        if (didPointerMove(pointerTracker, event)) {
          onHover()
        }
      }}
      onClick={onSelect}
      className={cn(
        'flex h-7.5 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs transition-colors',
        selected
          ? 'bg-accent font-medium text-accent-foreground'
          : 'text-foreground hover:bg-accent/60'
      )}
    >
      <TabSwitcherIcon item={item} />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.isDirty ? (
        <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground" />
      ) : isActive ? (
        <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/70" />
      ) : null}
      <span className="shrink-0 text-2xs text-muted-foreground">{tabSwitcherTypeLabel(item)}</span>
    </button>
  )
}

export function RecentTabSwitcherOverlay({
  items,
  selectedIndex,
  activeKey,
  onSelectIndex,
  onCommitIndex,
  onCancel
}: {
  items: readonly RecentTabSwitcherItem[]
  selectedIndex: number
  activeKey?: string | null
  onSelectIndex: (index: number) => void
  onCommitIndex: (index: number) => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const shortcut = getSwitchTabShortcutLabel()
  const pointerTracker = useRef<{ x: number; y: number } | null>(null)

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center pt-[12vh]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onCancel()
        }
      }}
    >
      <div
        className="w-[min(22.5rem,calc(100vw-3rem))] overflow-hidden rounded-[11px] border border-panel-border bg-panel-surface p-1.5 text-popover-foreground shadow-floating"
        role="listbox"
        aria-label={t('auto.components.tab.bar.RecentTabSwitcher.07ad4cd0b7', 'Switch tabs')}
      >
        <div className="flex items-center justify-between px-2 pb-1 pt-0.5 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
          <span>{t('auto.components.tab.bar.RecentTabSwitcher.329638ff6f', 'Switch Tab')}</span>
          <span>{items.length}</span>
        </div>
        <div className="scrollbar-sleek scrollbar-none max-h-[min(19.5rem,60vh)] overflow-y-auto overscroll-contain">
          <div className="flex flex-col gap-0.5">
            {items.map((item, index) => (
              <TabSwitcherRow
                key={item.key}
                item={item}
                selected={index === selectedIndex}
                isActive={activeKey != null && item.key === activeKey}
                pointerTracker={pointerTracker}
                onHover={() => onSelectIndex(index)}
                onSelect={() => onCommitIndex(index)}
              />
            ))}
          </div>
        </div>
        <div className="flex items-center justify-between px-2 pt-1.5 pb-0.5 text-2xs text-muted-foreground">
          <span>
            {t(
              'auto.components.tab.bar.RecentTabSwitcher.clickOrRelease',
              'Click or release to switch'
            )}
          </span>
          <span className="font-mono">
            {t('auto.components.tab.bar.RecentTabSwitcher.shortcutEscHint', '{{shortcut}} · Esc', {
              shortcut
            })}
          </span>
        </div>
      </div>
    </div>,
    document.body
  )
}
