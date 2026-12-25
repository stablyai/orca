import { Check, Search, X } from 'lucide-react'
import { DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { BotAgent } from '#shared/bot-types'
import type { BotLaunch } from '#shared/bots/chats/bot-launch'
import type { RelaySlot } from '#shared/bots/bot-model-relay'
import {
  AgentGlyph,
  effortLabel,
  entryKey,
  rowsLoadingText,
  seedEntries,
  type RelayModelEntry,
  type RelaySlotDraft
} from './bot-model-relay-catalog'

export function buildAllEntries(
  entries: readonly RelayModelEntry[],
  current: { agent: BotAgent; launch?: BotLaunch } | null
): RelayModelEntry[] {
  const list = [...entries]
  const model = current?.launch?.model
  if (
    current &&
    model &&
    !list.some((entry) => entry.agent === current.agent && entry.id === model)
  ) {
    const seeded = seedEntries(current.agent).find((entry) => entry.id === model)
    list.push(
      seeded ?? {
        agent: current.agent,
        id: model,
        label: model,
        efforts: [],
        defaultEffort: undefined
      }
    )
  }
  return list
}

export function slotRoleTitle(t: ReturnType<typeof useTranslate>, slot: RelaySlot): string {
  if (slot === 1) {
    return t('bots.modelRelay.rolePrimary', 'Primary model')
  }
  return slot === 2
    ? t('bots.modelRelay.roleBackup', 'Backup model')
    : t('bots.modelRelay.roleFallback', 'Fallback model')
}

export function draftSummaryText(
  t: ReturnType<typeof useTranslate>,
  clearRequested: boolean,
  hasCurrent: boolean,
  selectedEntry: RelayModelEntry | null,
  draft: RelaySlotDraft | null
): string {
  if (clearRequested) {
    return hasCurrent
      ? t('bots.modelRelay.draftCleared', 'After you confirm, automatic relay will skip this slot.')
      : t('bots.modelRelay.draftPickBackup', 'Choose a backup model.')
  }
  if (!selectedEntry) {
    return t('bots.modelRelay.draftPickBackup', 'Choose a backup model.')
  }
  const effort = draft?.effort
    ? effortLabel(
        selectedEntry.efforts.find((choice) => choice.value === draft.effort) ?? {
          value: draft.effort,
          label: draft.effort
        }
      )
    : t('bots.modelRelay.noEffort', 'No effort')
  return t('bots.modelRelay.draftSelected', 'Selected {{model}} · {{effort}}', {
    model: selectedEntry.label,
    effort
  })
}

export function RelayPickerHeader({
  slot,
  onClose
}: {
  slot: RelaySlot
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
      <DialogTitle>
        {t('bots.modelRelay.editTitle', 'Edit Model {{slot}} · {{role}}', {
          slot,
          role: slotRoleTitle(t, slot)
        })}
      </DialogTitle>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={t('bots.modelRelay.close', 'Close')}
        onClick={onClose}
      >
        <X className="size-3.5" />
      </Button>
    </div>
  )
}

export function RelayPickerSearchBar({
  query,
  engine,
  engines,
  onQueryChange,
  onEngineChange
}: {
  query: string
  engine: string
  engines: readonly (readonly [BotAgent, string])[]
  onQueryChange: (value: string) => void
  onEngineChange: (value: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center gap-2 px-4 pt-3">
      <div className="relative min-w-0 flex-1">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          autoFocus
          type="search"
          variant="sidebarSearch"
          density="compact"
          inset="leadingIcon"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={t('bots.modelRelay.searchPlaceholder', 'Search models or engines')}
          aria-label={t('bots.modelRelay.searchModels', 'Search models')}
        />
      </div>
      <select
        aria-label={t('bots.modelRelay.chooseEngine', 'Choose an engine')}
        value={engine}
        onChange={(event) => onEngineChange(event.target.value)}
        className="h-7 max-w-[120px] rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
      >
        <option value="">{t('bots.modelRelay.allEngines', 'All engines')}</option>
        {engines.map(([agent, label]) => (
          <option key={agent} value={agent}>
            {label}
          </option>
        ))}
      </select>
    </div>
  )
}

export function RelayPickerModelList({
  filtered,
  loading,
  slot,
  usedBy,
  draft,
  saving,
  onChoose
}: {
  filtered: readonly RelayModelEntry[]
  loading: boolean
  slot: RelaySlot
  usedBy: ReadonlyMap<string, RelaySlot>
  draft: RelaySlotDraft | null
  saving: boolean
  onChoose: (entry: RelayModelEntry) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="listbox"
      aria-label={t('bots.modelRelay.modelList', 'Models')}
      className="mt-3 max-h-[min(300px,45vh)] overflow-y-auto scrollbar-sleek px-2"
    >
      {filtered.length === 0 ? (
        <p className="px-2 py-6 text-center text-xs text-muted-foreground">
          {rowsLoadingText(t, loading)}
        </p>
      ) : (
        filtered.map((entry) => {
          const key = entryKey(entry)
          const usedBySlot = usedBy.get(key)
          const busySlot = usedBySlot === slot ? undefined : usedBySlot
          const selected =
            draft !== null && entryKey({ agent: draft.agent, id: draft.model }) === key
          return (
            <button
              key={key}
              type="button"
              role="option"
              data-model-relay-model={key}
              aria-selected={selected}
              disabled={busySlot !== undefined || saving}
              onClick={() => onChoose(entry)}
              title={`${structuredAgentLabel(entry.agent)} · ${entry.label}`}
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] outline-none',
                'hover:bg-accent focus-visible:bg-accent disabled:cursor-not-allowed disabled:opacity-50',
                selected && 'bg-accent'
              )}
            >
              <AgentGlyph agent={entry.agent} className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{entry.label}</span>
              <small className="shrink-0 text-xs text-muted-foreground">
                {structuredAgentLabel(entry.agent)}
              </small>
              {busySlot !== undefined ? (
                <small className="shrink-0 text-xs text-muted-foreground">
                  {t('bots.modelRelay.usedInSlot', 'In Model {{slot}}', { slot: busySlot })}
                </small>
              ) : selected ? (
                <Check aria-hidden className="size-3.5 shrink-0 text-foreground" />
              ) : null}
            </button>
          )
        })
      )}
    </div>
  )
}

export function RelayPickerEffortBar({
  selectedEntry,
  draft,
  saving,
  clearRequested,
  canClear,
  onChooseEffort,
  onClear
}: {
  selectedEntry: RelayModelEntry | null
  draft: RelaySlotDraft | null
  saving: boolean
  clearRequested: boolean
  canClear: boolean
  onChooseEffort: (value: string) => void
  onClear: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mt-3 flex items-center gap-2 border-t border-border/60 px-4 py-3">
      <small className="shrink-0 text-xs text-muted-foreground">
        {t('bots.modelRelay.effort', 'Effort')}
      </small>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        {selectedEntry && selectedEntry.efforts.length > 0 ? (
          selectedEntry.efforts.map((choice) => {
            const active = draft?.effort === choice.value
            return (
              <button
                key={choice.value}
                type="button"
                aria-pressed={active}
                disabled={saving || clearRequested}
                onClick={() => onChooseEffort(choice.value)}
                className={cn(
                  'rounded-md border px-2 py-0.5 text-xs transition-colors',
                  active
                    ? 'border-foreground/30 bg-foreground text-background'
                    : 'border-border bg-background text-foreground hover:bg-accent'
                )}
              >
                {effortLabel(choice)}
              </button>
            )
          })
        ) : (
          <span className="text-xs text-muted-foreground">
            {selectedEntry
              ? t('bots.modelRelay.noEffortLevels', 'No effort levels')
              : t('bots.modelRelay.pickModelForEffort', 'Pick a model to set effort')}
          </span>
        )}
      </div>
      {canClear ? (
        <Button
          type="button"
          variant="ghost-muted-destructive"
          size="xs"
          className="shrink-0"
          disabled={saving || clearRequested}
          onClick={onClear}
        >
          {t('bots.modelRelay.clearSlot', 'Clear slot')}
        </Button>
      ) : null}
    </div>
  )
}
