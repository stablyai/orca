import { useMemo, useState } from 'react'
import { Dialog, DialogContent, DialogDescription } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { Bot, BotAgent } from '#shared/bot-types'
import type { BotLaunch } from '#shared/bots/chats/bot-launch'
import type { RelaySlot } from '#shared/bots/bot-model-relay'
import {
  defaultEffortFor,
  entryKey,
  seedEntries,
  useRelayModelCatalog,
  type RelayModelEntry,
  type RelaySlotDraft
} from './bot-model-relay-catalog'
import {
  buildAllEntries,
  draftSummaryText,
  RelayPickerEffortBar,
  RelayPickerHeader,
  RelayPickerModelList,
  RelayPickerSearchBar
} from './bot-model-relay-picker-parts'

export { RelayAgentGlyph } from './bot-model-relay-catalog'

export type RelayPickerResult =
  | { clear: true }
  | { clear: false; agent: BotAgent; model: string; effort?: string }

type Props = {
  bot: Bot
  slot: RelaySlot
  open: boolean
  current: { agent: BotAgent; launch?: BotLaunch } | null
  usedBy: ReadonlyMap<string, RelaySlot>
  canClear: boolean
  saving: boolean
  onClose: () => void
  onConfirm: (result: RelayPickerResult) => void
}

function resolveSelectedEntry(
  allEntries: readonly RelayModelEntry[],
  draft: RelaySlotDraft | null
): RelayModelEntry | null {
  if (!draft) {
    return null
  }
  return (
    allEntries.find((entry) => entry.agent === draft.agent && entry.id === draft.model) ??
    seedEntries(draft.agent).find((entry) => entry.id === draft.model) ?? {
      agent: draft.agent,
      id: draft.model,
      label: draft.model,
      efforts: []
    }
  )
}

function initialDraft(
  current: { agent: BotAgent; launch?: BotLaunch } | null
): RelaySlotDraft | null {
  const model = current?.launch?.model
  if (!current || !model) {
    return null
  }
  const effort = current.launch?.options?.effort
  return { agent: current.agent, model, ...(effort ? { effort } : {}) }
}

export function BotModelRelayPicker({
  bot,
  slot,
  open,
  current,
  usedBy,
  canClear,
  saving,
  onClose,
  onConfirm
}: Props): React.JSX.Element {
  const t = useTranslate()
  const { entries, loading } = useRelayModelCatalog(bot, open)
  const configuredModel = current?.launch?.model
  const currentEffort = current?.launch?.options?.effort
  const currentKey = current && configuredModel ? `${current.agent}:${configuredModel}` : null
  const [draft, setDraft] = useState<RelaySlotDraft | null>(() => initialDraft(current))
  const [clearRequested, setClearRequested] = useState(false)
  const [query, setQuery] = useState('')
  const [engine, setEngine] = useState('')

  const allEntries = useMemo(() => buildAllEntries(entries, current), [current, entries])
  const selectedEntry = resolveSelectedEntry(allEntries, draft)

  const engines = useMemo(() => {
    const seen = new Map<BotAgent, string>()
    for (const entry of allEntries) {
      if (!seen.has(entry.agent)) {
        seen.set(entry.agent, structuredAgentLabel(entry.agent))
      }
    }
    return [...seen.entries()]
  }, [allEntries])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return allEntries.filter((entry) => {
      if (engine && entry.agent !== engine) {
        return false
      }
      if (!needle) {
        return true
      }
      return `${entry.label} ${entry.id} ${entry.agent} ${structuredAgentLabel(entry.agent)}`
        .toLowerCase()
        .includes(needle)
    })
  }, [allEntries, engine, query])

  const changed = clearRequested
    ? current !== null
    : draft !== null &&
      (entryKey({ agent: draft.agent, id: draft.model }) !== currentKey ||
        draft.effort !== currentEffort)
  const canConfirm = changed && !saving && (clearRequested || draft !== null)

  const chooseEntry = (entry: RelayModelEntry): void => {
    setClearRequested(false)
    setDraft((previous) => ({
      agent: entry.agent,
      model: entry.id,
      effort: defaultEffortFor(
        entry,
        previous && previous.agent === entry.agent && previous.model === entry.id
          ? previous.effort
          : undefined
      )
    }))
  }

  const confirm = (): void => {
    if (!canConfirm) {
      return
    }
    if (clearRequested) {
      onConfirm({ clear: true })
      return
    }
    if (draft) {
      onConfirm({
        clear: false,
        agent: draft.agent,
        model: draft.model,
        ...(draft.effort ? { effort: draft.effort } : {})
      })
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        surface="panel"
        size="flush"
        showCloseButton={false}
        className="max-w-[460px]"
        onEscapeKeyDown={(event) => {
          event.preventDefault()
          onClose()
        }}
      >
        <DialogDescription className="sr-only">
          {t(
            'bots.modelRelay.pickerDescription',
            'Choose a model and reasoning effort for this relay slot.'
          )}
        </DialogDescription>
        <RelayPickerHeader slot={slot} onClose={onClose} />
        <RelayPickerSearchBar
          query={query}
          engine={engine}
          engines={engines}
          onQueryChange={setQuery}
          onEngineChange={setEngine}
        />
        <RelayPickerModelList
          filtered={filtered}
          loading={loading}
          slot={slot}
          usedBy={usedBy}
          draft={draft}
          saving={saving}
          onChoose={chooseEntry}
        />
        {loading ? (
          <div className="px-4 pt-1 text-xs text-muted-foreground">
            {t('bots.modelRelay.loadingModels', 'Loading models…')}
          </div>
        ) : null}
        <RelayPickerEffortBar
          selectedEntry={selectedEntry}
          draft={draft}
          saving={saving}
          clearRequested={clearRequested}
          canClear={canClear}
          onChooseEffort={(value) => setDraft((prev) => (prev ? { ...prev, effort: value } : prev))}
          onClear={() => {
            setDraft(null)
            setClearRequested(true)
          }}
        />
        <div className="px-4 pb-1 text-xs text-muted-foreground" aria-live="polite">
          {draftSummaryText(t, clearRequested, current !== null, selectedEntry, draft)}
        </div>
        <div className="flex items-center justify-end gap-2 px-4 py-3">
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onClose}>
            {t('bots.modelRelay.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            data-model-relay-picker-confirm=""
            disabled={!canConfirm}
            onClick={confirm}
          >
            {t('bots.modelRelay.confirmEdit', 'Confirm changes')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
