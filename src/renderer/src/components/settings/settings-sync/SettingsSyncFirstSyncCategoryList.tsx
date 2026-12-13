import { useRef, useState } from 'react'
import { Check, ChevronRight } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  SettingsSyncCategory,
  SettingsSyncConflictChoice,
  SettingsSyncDiffItem,
  SettingsSyncPendingChoice
} from '../../../../../shared/settings-sync/settings-sync-types'
import {
  formatSyncConflictPair,
  formatSyncValueFull,
  getSyncCategoryLabel
} from './settings-sync-format'

function ConflictChoiceOption({
  selected,
  tabIndex,
  disabled,
  sourceLabel,
  valueText,
  buttonRef,
  onSelect,
  onMoveFocus
}: {
  selected: boolean
  tabIndex: number
  disabled: boolean
  sourceLabel: string
  valueText: string
  buttonRef?: React.Ref<HTMLButtonElement>
  onSelect: () => void
  onMoveFocus: () => void
}): React.JSX.Element {
  return (
    <button
      ref={buttonRef}
      type="button"
      role="radio"
      tabIndex={tabIndex}
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (
          event.key === 'ArrowLeft' ||
          event.key === 'ArrowRight' ||
          event.key === 'ArrowUp' ||
          event.key === 'ArrowDown'
        ) {
          event.preventDefault()
          onMoveFocus()
        }
      }}
      className={cn(
        'flex min-w-0 cursor-pointer flex-col gap-1 rounded-md border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50',
        selected
          ? 'border-foreground/40 bg-accent text-foreground'
          : 'border-border bg-background/60 text-foreground hover:bg-accent/50'
      )}
    >
      <span className="flex items-center justify-between gap-2 text-2xs font-medium text-muted-foreground">
        <span>{sourceLabel}</span>
        {selected ? <Check aria-hidden="true" className="size-3 shrink-0 text-foreground" /> : null}
      </span>
      <span className="break-words text-xs font-medium text-foreground">{valueText}</span>
    </button>
  )
}

function ConflictChoiceGroup({
  item,
  chosen,
  disabled,
  firstChoiceRef,
  onSelectResolution
}: {
  item: SettingsSyncDiffItem
  chosen: SettingsSyncConflictChoice | undefined
  disabled: boolean
  firstChoiceRef?: React.RefObject<HTMLButtonElement | null>
  onSelectResolution: (id: string, pick: SettingsSyncConflictChoice) => void
}): React.JSX.Element {
  const t = useTranslate()
  const localRef = useRef<HTMLButtonElement>(null)
  const cloudRef = useRef<HTMLButtonElement>(null)
  const labelId = `first-sync-item-${item.id}`
  const { localText, remoteText } = formatSyncConflictPair(item.localValue, item.remoteValue, t)

  const assignLocalRef = (node: HTMLButtonElement | null): void => {
    localRef.current = node
    if (firstChoiceRef) {
      firstChoiceRef.current = node
    }
  }

  return (
    <div className="space-y-2 py-2.5 text-xs">
      <p id={labelId} className="font-medium text-foreground">
        {item.label}
      </p>
      <div role="radiogroup" aria-labelledby={labelId} className="grid gap-2 sm:grid-cols-2">
        <ConflictChoiceOption
          buttonRef={assignLocalRef}
          selected={chosen === 'local'}
          tabIndex={chosen === 'cloud' ? -1 : 0}
          disabled={disabled}
          sourceLabel={t('settings.settingsSync.keepLocal', 'This computer')}
          valueText={localText}
          onSelect={() => onSelectResolution(item.id, 'local')}
          onMoveFocus={() => {
            onSelectResolution(item.id, 'cloud')
            cloudRef.current?.focus()
          }}
        />
        <ConflictChoiceOption
          buttonRef={cloudRef}
          selected={chosen === 'cloud'}
          tabIndex={chosen === 'cloud' ? 0 : -1}
          disabled={disabled}
          sourceLabel={t('settings.settingsSync.useCloud', 'Cloud')}
          valueText={remoteText}
          onSelect={() => onSelectResolution(item.id, 'cloud')}
          onMoveFocus={() => {
            onSelectResolution(item.id, 'local')
            localRef.current?.focus()
          }}
        />
      </div>
    </div>
  )
}

export function SettingsSyncFirstSyncCategoryList({
  diff,
  changedCategories,
  isLocalPristine,
  firstConflictId,
  firstChoiceRef,
  busy,
  resolutions,
  onSelectResolution
}: {
  diff: SettingsSyncPendingChoice['diff']
  changedCategories: SettingsSyncCategory[]
  isLocalPristine: boolean
  firstConflictId: string | null
  firstChoiceRef: React.RefObject<HTMLButtonElement | null>
  busy: boolean
  resolutions: Record<string, SettingsSyncConflictChoice>
  onSelectResolution: (id: string, pick: SettingsSyncConflictChoice) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [expandedCategories, setExpandedCategories] = useState<
    Partial<Record<SettingsSyncCategory, boolean>>
  >(() => {
    const init: Partial<Record<SettingsSyncCategory, boolean>> = {}
    for (const item of diff.items) {
      if (item.kind === 'conflict') {
        init[item.category] = true
      }
    }
    if (Object.keys(init).length === 0) {
      for (const cat of changedCategories.length <= 2
        ? changedCategories
        : changedCategories.slice(0, 1)) {
        init[cat] = true
      }
    }
    return init
  })
  const [expandedAllCategories, setExpandedAllCategories] = useState<
    Partial<Record<SettingsSyncCategory, boolean>>
  >({})

  const toggleCategoryOpen = (cat: SettingsSyncCategory): void =>
    setExpandedCategories((prev) => ({ ...prev, [cat]: !prev[cat] }))

  const itemsByCategory = (cat: SettingsSyncCategory): SettingsSyncDiffItem[] =>
    diff.items.filter((item) => item.category === cat)

  return (
    <div className="divide-y divide-border/70 rounded-lg border border-border">
      {changedCategories.map((cat) => {
        const items = [...itemsByCategory(cat)].sort(
          (a, b) => Number(b.kind === 'conflict') - Number(a.kind === 'conflict')
        )
        const isOpen = expandedCategories[cat] === true
        const showAll = expandedAllCategories[cat] === true
        const visibleItems = showAll ? items : items.slice(0, 40)
        const unresolvedInCat = isLocalPristine
          ? 0
          : items.filter((item) => item.kind === 'conflict' && !resolutions[item.id]).length

        return (
          <div key={cat}>
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => toggleCategoryOpen(cat)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs transition-colors hover:bg-accent/50"
            >
              <span className="flex items-center gap-2 font-medium text-foreground">
                <ChevronRight
                  aria-hidden="true"
                  className={cn(
                    'size-3.5 text-muted-foreground transition-transform duration-200 ease-out motion-reduce:transition-none',
                    isOpen && 'rotate-90'
                  )}
                />
                {getSyncCategoryLabel(cat, t)}
              </span>
              <span className="flex items-center gap-1.5">
                {cat === 'keybindings' && diff.otherOsKeybindingDiffs > 0 ? (
                  <Badge variant="compactMuted">
                    {t(
                      'settings.settingsSync.firstSync.otherOsKb',
                      '{{thisOs}} this OS · {{otherOs}} other OS',
                      {
                        thisOs: diff.thisOsKeybindingDiffs,
                        otherOs: diff.otherOsKeybindingDiffs
                      }
                    )}
                  </Badge>
                ) : null}
                {unresolvedInCat > 0 ? (
                  <Badge variant="warning">
                    {t('settings.settingsSync.firstSync.conflictCount', '{{count}} to choose', {
                      count: unresolvedInCat,
                      defaultValue_one: '1 to choose'
                    })}
                  </Badge>
                ) : (
                  <Badge variant="compactMuted">{diff.byCategory[cat]}</Badge>
                )}
              </span>
            </button>
            <Collapse open={isOpen}>
              <div className="divide-y divide-border/50 border-t border-border/60 bg-muted/15 px-3.5">
                {visibleItems.map((item) => {
                  if (item.kind === 'conflict' && !isLocalPristine) {
                    return (
                      <ConflictChoiceGroup
                        key={item.id}
                        item={item}
                        chosen={resolutions[item.id]}
                        disabled={busy}
                        firstChoiceRef={item.id === firstConflictId ? firstChoiceRef : undefined}
                        onSelectResolution={onSelectResolution}
                      />
                    )
                  }
                  const valueText = formatSyncValueFull(
                    item.kind === 'local-only' ? item.localValue : item.remoteValue,
                    t
                  )
                  return (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="font-medium text-foreground">{item.label}</p>
                        <p className="break-words text-2xs text-muted-foreground">{valueText}</p>
                      </div>
                      <Badge variant="compactMuted">
                        {item.kind === 'local-only'
                          ? t('settings.settingsSync.firstSync.keptLocal', 'Keep local')
                          : t('settings.settingsSync.firstSync.fromCloud', 'From cloud')}
                      </Badge>
                    </div>
                  )
                })}
                {!showAll && items.length > 40 ? (
                  <div className="py-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => setExpandedAllCategories((prev) => ({ ...prev, [cat]: true }))}
                    >
                      {t(
                        'settings.settingsSync.firstSync.showAllItems',
                        'Show all {{count}} changes',
                        { count: items.length }
                      )}
                    </Button>
                  </div>
                ) : null}
              </div>
            </Collapse>
          </div>
        )
      })}
    </div>
  )
}
