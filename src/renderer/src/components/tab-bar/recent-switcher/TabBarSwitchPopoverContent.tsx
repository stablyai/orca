import React, { useMemo, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { PopoverContent } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { activateCyclableTab } from '@/lib/workspace/tabs/ipc-tab-switch'
import { activateFloatingWorkspaceCyclableTab } from '@/components/floating-terminal/workspace/floating-workspace-terminal-actions'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  buildRecentTabSwitcherModel,
  normalizeCtrlTabOrderMode,
  type RecentTabSwitcherItem
} from './recent-tab-switching'
import {
  getSwitchTabShortcutLabel,
  TabSwitcherRow,
  tabSwitcherTypeLabel
} from './RecentTabSwitcherOverlay'

const EMPTY_ITEMS: readonly RecentTabSwitcherItem[] = []

function readSwitcherModel(worktreeId: string) {
  const store = useAppStore.getState()
  return buildRecentTabSwitcherModel(
    store,
    worktreeId,
    normalizeCtrlTabOrderMode(store.settings?.ctrlTabOrderMode)
  )
}

function activateSwitcherItem(worktreeId: string, item: RecentTabSwitcherItem): void {
  const store = useAppStore.getState()
  if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    activateFloatingWorkspaceCyclableTab(store, item)
  } else {
    activateCyclableTab(store, item)
  }
}

export function TabBarSwitchPopoverContent({
  worktreeId,
  onClose
}: {
  worktreeId: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const committedRef = useRef(false)
  const pointerTracker = useRef<{ x: number; y: number } | null>(null)

  const model = useMemo(() => readSwitcherModel(worktreeId), [worktreeId])

  const items = model?.items ?? EMPTY_ITEMS
  const activeKey = model ? (model.items[model.activeIndex]?.key ?? null) : null
  const shortcut = getSwitchTabShortcutLabel()

  const filteredItems = useMemo(() => {
    const trimmed = query.trim().toLowerCase()
    if (!trimmed) {
      return items
    }
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(trimmed) ||
        tabSwitcherTypeLabel(item).toLowerCase().includes(trimmed)
    )
  }, [items, query])

  const clampedIndex =
    filteredItems.length === 0 ? -1 : Math.min(selectedIndex, filteredItems.length - 1)

  const commitItem = (item: RecentTabSwitcherItem): void => {
    committedRef.current = true
    onClose()
    activateSwitcherItem(worktreeId, item)
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (isImeOwnedKeyboardEvent(event)) {
      return
    }
    if (event.key === 'ArrowDown' && filteredItems.length > 0) {
      event.preventDefault()
      setSelectedIndex((prev) => (prev + 1) % filteredItems.length)
      return
    }
    if (event.key === 'ArrowUp' && filteredItems.length > 0) {
      event.preventDefault()
      setSelectedIndex((prev) => (prev - 1 + filteredItems.length) % filteredItems.length)
      return
    }
    if (event.key === 'Enter' && clampedIndex >= 0) {
      event.preventDefault()
      const target = filteredItems[clampedIndex]
      if (target) {
        commitItem(target)
      }
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    }
  }

  return (
    <PopoverContent
      align="end"
      sideOffset={6}
      tone="panel"
      className="w-[min(19.5rem,calc(100vw-1rem))]"
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        inputRef.current?.focus()
      }}
      onCloseAutoFocus={(event) => {
        // Why: keep focus on the newly activated tab instead of returning it to the trigger button.
        if (committedRef.current) {
          event.preventDefault()
        }
      }}
    >
      <div className="flex flex-col gap-1.5 p-1.5">
        <div className="flex h-8 items-center gap-2 rounded-md bg-muted/60 px-2.5">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setSelectedIndex(0)
            }}
            onKeyDown={handleKeyDown}
            placeholder={t(
              'auto.components.tab.bar.RecentTabSwitcher.filterPlaceholder',
              'Filter open tabs…'
            )}
            aria-label={t(
              'auto.components.tab.bar.RecentTabSwitcher.filterPlaceholder',
              'Filter open tabs…'
            )}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
          />
          <span className="shrink-0 font-mono text-2xs text-muted-foreground">{shortcut}</span>
        </div>

        <div className="flex items-center justify-between px-2 pt-0.5 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
          <span>
            {t('auto.components.tab.bar.RecentTabSwitcher.recentTabsHeading', 'Recent tabs')}
          </span>
          <span>
            {t(
              'auto.components.tab.bar.RecentTabSwitcher.filteredCount',
              '{{shown}} of {{total}}',
              {
                shown: filteredItems.length,
                total: items.length
              }
            )}
          </span>
        </div>

        <div
          role="listbox"
          aria-label={t('auto.components.tab.bar.RecentTabSwitcher.07ad4cd0b7', 'Switch tabs')}
          className="scrollbar-sleek scrollbar-none max-h-[min(19.5rem,55vh)] overflow-y-auto overscroll-contain"
        >
          {filteredItems.length > 0 ? (
            <div className="flex flex-col gap-0.5">
              {filteredItems.map((item, index) => (
                <TabSwitcherRow
                  key={item.key}
                  item={item}
                  selected={index === clampedIndex}
                  isActive={activeKey != null && item.key === activeKey}
                  pointerTracker={pointerTracker}
                  onHover={() => setSelectedIndex(index)}
                  onSelect={() => commitItem(item)}
                />
              ))}
            </div>
          ) : (
            <div className="py-4 text-center text-xs text-muted-foreground">
              {t('auto.components.tab.bar.RecentTabSwitcher.noMatches', 'No matching tabs')}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between px-2 pt-0.5 text-2xs text-muted-foreground">
          <span>
            {t(
              'auto.components.tab.bar.RecentTabSwitcher.clickOrEnter',
              'Click or Enter to switch'
            )}
          </span>
          <span className="font-mono">
            {t(
              'auto.components.tab.bar.RecentTabSwitcher.quickFlipEscHint',
              '{{shortcut}} quick flip · Esc',
              { shortcut }
            )}
          </span>
        </div>
      </div>
    </PopoverContent>
  )
}
