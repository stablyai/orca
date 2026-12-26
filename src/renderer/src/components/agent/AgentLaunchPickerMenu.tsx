import { useCallback, useEffect, useRef, useState, type ComponentProps, type Ref } from 'react'
import { useAppStore } from '@/store/index'
import { agentPickerDraftTargetAlive } from './agent-picker-draft-liveness'
import { Input } from '@/components/ui/input'
import { Terminal } from 'lucide-react'
import { agentPickerBlankTerminalMatches } from '@/lib/agent-catalog/agent-picker-search'
import { useOpeningFocusRing } from '@/lib/keyboard/use-opening-focus-ring'
import { AgentDefaultContextMenu } from './agent-combobox-items'
import { AgentPickerResultsScroller } from './AgentPickerResultsScroller'
import { useAgentPickerEntriesWithCopies } from './launch-menu/AgentCopyMenuItems'
import { AgentPickerMenuRow, type AgentPickerMenuLaunch } from './AgentLaunchPickerMenuRow'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { choiceMatches, type AgentPickerChoice } from './agent-picker-search-rows'
import { useTranslate } from '@/i18n/use-translate'
import { retireAgentPickerDrafts, type AgentPickerSetupIdentity } from './AgentLaunchSetupButton'
import type { NewTabAgentMenuModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import {
  useAgentPickerInventoryEntries,
  type AgentPickerInventorySource
} from './use-agent-launch-picker-inventory'
import { searchAgentPickerSetups } from '../../../../shared/agent-launch/picker/agent-launch-picker-search'
import {
  isAgentMenuZeroReady,
  listAgentPickerEntries
} from '../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import { AgentInstallOffers } from './AgentInstallOffers'
import {
  agentPickerEntryKey,
  type AgentPickerDraft,
  type AgentPickerDraftOwner,
  type AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

/** Drops kept setups whose workspace, repo or host is gone. */
export function useRetiredAgentPickerDrafts(
  entries: readonly AgentPickerEntry[],
  draftScope: AgentPickerDraftOwner | undefined,
  mode: 'launch' | 'select' | undefined,
  setupDisabled?: boolean
) {
  useEffect(() => {
    if (setupDisabled) {
      return
    }
    retireAgentPickerDrafts(
      entries,
      draftScope,
      agentPickerDraftTargetAlive(useAppStore.getState()),
      mode
    )
  }, [entries, draftScope, mode, setupDisabled])
}

export function AgentLaunchPickerMenu({
  model,
  draftScope,
  shortcutLabels,
  disabled,
  setupDisabled,
  mode,
  value,
  draftForEntry,
  runLaunch,
  entries,
  agent,
  hideSearch,
  initialQuery = '',
  searchInputRef,
  onSelectAgent,
  defaultAgent,
  onSetDefault,
  onSelectBlankTerminal,
  choices
}: {
  model?: NewTabAgentMenuModel
  draftScope?: object
  shortcutLabels?: ReadonlyMap<AgentPickerEntry['agent'], string>
  disabled?: boolean
  setupDisabled?: boolean
  mode?: 'launch' | 'select'
  value?: AgentPickerDraft
  draftForEntry?: (entry: AgentPickerEntry) => AgentPickerDraft
  runLaunch: AgentPickerMenuLaunch
  entries: AgentPickerEntry[]
  /** The form's current agent, kept visible even when not installed on the host. */
  agent?: AgentPickerEntry['agent'] | null
  hideSearch?: boolean
  /** Seeds the search field; read once when the menu mounts. */
  initialQuery?: string
  /** A supplied ref gives the owning popup control of initial focus. */
  searchInputRef?: Ref<HTMLInputElement>
  onSelectAgent?: (agent: AgentPickerEntry['agent']) => void
  defaultAgent?: AgentPickerEntry['agent'] | 'blank' | null
  onSetDefault?: (agent: AgentPickerEntry['agent'] | 'blank') => void
  onSelectBlankTerminal?: () => void
  /** Non-agent rows; a search lists the ones it matches and Enter can pick them. */
  choices?: readonly AgentPickerChoice[]
}) {
  const t = useTranslate()
  useRetiredAgentPickerDrafts(entries, draftScope, mode, setupDisabled)
  const terminalBlocked = mode !== 'select' && model?.state === 'settled' && model.terminalPending
  const [query, setQuery] = useState(initialQuery)
  const [searchFocused, setSearchFocused] = useState(false)
  // The search always opens focused, by autoFocus or by the owning popup.
  const focusRing = useOpeningFocusRing(true)
  const [activeSetup, setActiveSetup] = useState<{
    id: string
    agent: AgentPickerEntry['agent']
    /** `agentPickerEntryKey`: a copy shares its base agent's `agent`. */
    entryKey: string
    preset?: AgentPickerSetupIdentity
    label: string
  } | null>(null)
  const openSetup = activeSetup?.id ?? null
  const root = useRef<HTMLDivElement>(null)
  const focusSearch = useCallback(() => {
    root.current?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true })
  }, [])
  const matchingSetups = setupDisabled ? [] : searchAgentPickerSetups(entries, query)
  const zeroReady = !query.trim() && isAgentMenuZeroReady(model)
  const matchingEntries = zeroReady
    ? []
    : listAgentPickerEntries(entries, query, [value?.agent, agent])
  const setups = [...matchingSetups]
  const visible = [...matchingEntries]
  // Filtering changes presentation; an active owner survives its result row disappearing.
  if (activeSetup) {
    const entry = entries.find((entry) => agentPickerEntryKey(entry) === activeSetup.entryKey)
    if (
      entry &&
      activeSetup.preset &&
      !setups.some(
        (setup) =>
          setup.entry === entry &&
          setup.model.id === activeSetup.preset?.model &&
          setup.choices.options?.effort === activeSetup.preset.effort
      )
    ) {
      setups.push({
        entry,
        model: {
          id: activeSetup.preset.model,
          label: activeSetup.label,
          isDefault: false,
          efforts: []
        },
        label: activeSetup.label,
        choices: {
          model: activeSetup.preset.model,
          ...(activeSetup.preset.effort ? { options: { effort: activeSetup.preset.effort } } : {})
        }
      })
    } else if (entry && !activeSetup.preset && !visible.includes(entry)) {
      visible.push(entry)
    }
  }
  // Why: Enter in the search picks the first enabled row, so show it highlighted like cmdk comboboxes.
  const enabled = (entry: AgentPickerEntry) => !disabled && entry.surfaces.length > 0
  const showBlankTerminal = !!onSelectBlankTerminal && agentPickerBlankTerminalMatches(query)
  // Why: a query naming an agent ("codex") should surface that agent before other agents' model setups.
  const firstEntry = showBlankTerminal ? undefined : matchingEntries.find(enabled)
  const firstSetup =
    showBlankTerminal || firstEntry
      ? undefined
      : matchingSetups.find((setup) => enabled(setup.entry))
  const showSearchDefault = searchFocused && query.trim().length > 0
  const shownChoices = (choices ?? []).filter(
    (choice) => !query.trim() || choiceMatches(choice, query)
  )
  const searchAgentsLabel = t('agentPicker.searchAgents', 'Search agents…')
  return (
    <div ref={root} data-agent-launch-picker="true">
      {!hideSearch ? (
        <div className="px-1 pt-0.5 pb-1.5">
          <Input
            ref={searchInputRef}
            value={query}
            autoFocus={!searchInputRef}
            focusFeedback={focusRing.focusFeedback}
            onPointerDown={focusRing.onPointerDown}
            onBlur={() => {
              focusRing.onBlur()
              setSearchFocused(false)
            }}
            onFocus={(event) => {
              focusRing.onFocus()
              setSearchFocused(true)
              // Why: a seeded query must keep the caret after the typed key.
              const end = event.currentTarget.value.length
              event.currentTarget.setSelectionRange(end, end)
            }}
            placeholder={
              setupDisabled ? searchAgentsLabel : t('agentPicker.search', 'Search, e.g. Opus 5.5…')
            }
            aria-label={
              setupDisabled
                ? searchAgentsLabel
                : t('agentPicker.searchAllModelsAndAgents', 'Search all models and agents')
            }
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                return
              }
              focusRing.onKeyDown()
              event.stopPropagation()
              if (event.key === 'Enter' || event.key === 'ArrowDown') {
                event.preventDefault()
                const first = root.current?.querySelector<HTMLElement>(
                  event.key === 'Enter'
                    ? '[data-agent-picker-agent-results] [role="menuitem"]:not([data-disabled], [data-search-excluded])'
                    : '[data-agent-picker-results] [role="menuitem"]:not([data-disabled])'
                )
                if (event.key === 'Enter') {
                  first?.click()
                } else {
                  first?.focus()
                }
              }
            }}
          />
        </div>
      ) : null}
      <AgentPickerResultsScroller>
        <div data-agent-picker-agent-results>
          {showBlankTerminal ? (
            <AgentDefaultContextMenu
              isDefault={defaultAgent === 'blank'}
              onSetDefault={onSetDefault ? () => onSetDefault('blank') : undefined}
            >
              <DropdownMenuItem
                variant="launch"
                disabled={disabled}
                data-search-default={showSearchDefault || undefined}
                onSelect={onSelectBlankTerminal}
              >
                <Terminal className="size-4" />
                {t('auto.components.agent.AgentCombobox.986f946354', 'Blank Terminal')}
              </DropdownMenuItem>
            </AgentDefaultContextMenu>
          ) : null}
          {zeroReady ? (
            <AgentInstallOffers
              model={model}
              entries={entries}
              disabled={disabled}
              runLaunch={runLaunch}
              hideAgentSettings
            />
          ) : (
            <>
              {visible.map((entry) => {
                const source = draftForEntry?.(entry)
                // A copy is launched, never picked as an agent or the default.
                const base = !entry.copy
                return (
                  <AgentPickerMenuRow
                    key={agentPickerEntryKey(entry)}
                    draftScope={draftScope}
                    entry={entry}
                    mode={mode}
                    searchDefault={showSearchDefault && entry === firstEntry}
                    searchExcluded={!matchingEntries.includes(entry)}
                    source={source}
                    selected={base && value?.agent === entry.agent ? value : undefined}
                    setupDisabled={setupDisabled}
                    openSetup={openSetup}
                    onSetupOpenChange={setActiveSetup}
                    returnFocus={hideSearch ? undefined : focusSearch}
                    disabled={disabled}
                    terminalBlocked={terminalBlocked}
                    runLaunch={runLaunch}
                    onSelectAgent={onSelectAgent}
                    isDefault={base && defaultAgent === entry.agent}
                    onSetDefault={base ? onSetDefault : undefined}
                    shortcut={
                      base && mode !== 'select' ? shortcutLabels?.get(entry.agent) : undefined
                    }
                  />
                )
              })}
              {setups.map((setup) => {
                const source = draftForEntry?.(setup.entry)
                return (
                  <AgentPickerMenuRow
                    key={`${agentPickerEntryKey(setup.entry)}:${setup.model.id}:${setup.choices.options?.effort ?? ''}`}
                    draftScope={draftScope}
                    draftId={`${setup.entry.copy ? `${setup.entry.copy.id}:` : ''}${setup.model.id}:${setup.choices.options?.effort ?? ''}`}
                    initialModel={setup.model.id}
                    initialEffort={setup.choices.options?.effort}
                    entry={setup.entry}
                    mode={mode}
                    setupDisabled={setupDisabled}
                    openSetup={openSetup}
                    onSetupOpenChange={setActiveSetup}
                    returnFocus={hideSearch ? undefined : focusSearch}
                    label={setup.label}
                    searchDefault={showSearchDefault && setup === firstSetup}
                    searchExcluded={!matchingSetups.includes(setup)}
                    source={source}
                    selected={
                      !setup.entry.copy && value?.agent === setup.entry.agent ? value : undefined
                    }
                    onSelectAgent={onSelectAgent}
                    disabled={disabled}
                    terminalBlocked={terminalBlocked}
                    runLaunch={runLaunch}
                  />
                )
              })}
            </>
          )}
          {shownChoices.map((choice) => (
            <DropdownMenuItem key={choice.id} disabled={disabled} onSelect={choice.onSelect}>
              {choice.icon}
              {choice.label}
            </DropdownMenuItem>
          ))}
          {!zeroReady &&
          !showBlankTerminal &&
          !matchingEntries.length &&
          !matchingSetups.length &&
          !shownChoices.length ? (
            <DropdownMenuItem disabled>
              {t('auto.components.agent.AgentCombobox.579c768bde', 'No agents match your search.')}
            </DropdownMenuItem>
          ) : null}
        </div>
      </AgentPickerResultsScroller>
    </div>
  )
}

// Subscribe here so inventory updates do not re-render the tab bar.
export function SubscribedAgentLaunchPickerMenu({
  inventory,
  ...props
}: Omit<ComponentProps<typeof AgentLaunchPickerMenu>, 'entries'> & {
  inventory: AgentPickerInventorySource
}) {
  const entries = useAgentPickerEntriesWithCopies(
    useAgentPickerInventoryEntries(inventory),
    props.model?.state === 'settled' ? props.model.detection.detectedIds : null
  )
  return <AgentLaunchPickerMenu {...props} entries={entries} />
}
