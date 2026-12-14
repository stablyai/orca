import {
  selectWorktreesByRepo,
  selectFolderWorkspaces
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useEffect, useRef, useState, type ComponentProps, type Ref } from 'react'
import { useAppStore } from '@/store/index'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { Input } from '@/components/ui/input'
import { Terminal } from 'lucide-react'
import { agentPickerBlankTerminalMatches } from '@/lib/agent-catalog/agent-picker-search'
import { useOpeningFocusRing } from '@/lib/keyboard/use-opening-focus-ring'
import { AgentDefaultContextMenu } from './agent-combobox-items'
import { AgentPickerResultsScroller } from './AgentPickerResultsScroller'
import { AgentPickerMenuRow, type AgentPickerMenuLaunch } from './AgentLaunchPickerMenuRow'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { choiceMatches, type AgentPickerChoice } from './agent-picker-search-rows'
import { useTranslate } from '@/i18n/use-translate'
import { retireAgentPickerDrafts, type AgentPickerSetupIdentity } from './AgentLaunchSetupButton'
import type { NewTabAgentMenuModel } from './launch-menu/new-tab-agent-menu-model'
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
import type {
  AgentPickerDraft,
  AgentPickerDraftOwner,
  AgentPickerEntry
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
    const state = useAppStore.getState()
    // Built only for drafts that name a workspace or repo; a new bot's picker names neither.
    let workspaces: Set<string> | undefined
    let repos: Set<string> | undefined
    const hasWorkspace = (id: string) => {
      if (workspaces == null) {
        workspaces = new Set([
          ...Object.values(selectWorktreesByRepo(state) ?? {})
            .flat()
            .map((row) => row.id),
          ...(selectFolderWorkspaces(state) ?? []).map((row) => `folder:${row.id}`)
        ])
      }
      return workspaces.has(id)
    }
    const hasRepo = (id: string) => {
      if (repos == null) {
        repos = new Set((state.repos ?? []).map((repo) => repo.id))
      }
      return repos.has(id)
    }
    retireAgentPickerDrafts(
      entries,
      draftScope,
      (target) => {
        const host = parseExecutionHostId(target.executionHostId)
        return (
          !(
            host?.kind === 'runtime' && state.removedRuntimeEnvironmentIds?.has(host.environmentId)
          ) &&
          (!target.worktreeId || hasWorkspace(target.worktreeId)) &&
          (!target.repoId || hasRepo(target.repoId))
        )
      },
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
    preset?: AgentPickerSetupIdentity
    label: string
  } | null>(null)
  const openSetup = activeSetup?.id ?? null
  const root = useRef<HTMLDivElement>(null)
  const setups = setupDisabled ? [] : searchAgentPickerSetups(entries, query)
  const zeroReady = !query.trim() && isAgentMenuZeroReady(model)
  const visible = zeroReady ? [] : listAgentPickerEntries(entries, query, [value?.agent, agent])
  // Filtering changes presentation; an active owner survives its result row disappearing.
  if (activeSetup) {
    const entry = entries.find((entry) => entry.agent === activeSetup.agent)
    if (
      entry &&
      activeSetup.preset &&
      !setups.some(
        (setup) =>
          setup.entry.agent === entry.agent &&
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
  const firstEntry = showBlankTerminal ? undefined : visible.find(enabled)
  const firstSetup =
    showBlankTerminal || firstEntry ? undefined : setups.find((setup) => enabled(setup.entry))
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
                const results =
                  event.key === 'Enter'
                    ? '[data-agent-picker-agent-results]'
                    : '[data-agent-picker-results]'
                const first = root.current?.querySelector<HTMLElement>(
                  `${results} [role="menuitem"]:not([data-disabled])`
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
                return (
                  <AgentPickerMenuRow
                    key={entry.agent}
                    draftScope={draftScope}
                    entry={entry}
                    mode={mode}
                    searchDefault={showSearchDefault && entry === firstEntry}
                    source={source}
                    selected={value?.agent === entry.agent ? value : undefined}
                    setupDisabled={setupDisabled}
                    openSetup={openSetup}
                    onSetupOpenChange={setActiveSetup}
                    disabled={disabled}
                    terminalBlocked={terminalBlocked}
                    runLaunch={runLaunch}
                    onSelectAgent={onSelectAgent}
                    isDefault={defaultAgent === entry.agent}
                    onSetDefault={onSetDefault}
                    shortcut={mode !== 'select' ? shortcutLabels?.get(entry.agent) : undefined}
                  />
                )
              })}
              {setups.map((setup) => {
                const source = draftForEntry?.(setup.entry)
                return (
                  <AgentPickerMenuRow
                    key={`${setup.entry.agent}:${setup.model.id}:${setup.choices.options?.effort ?? ''}`}
                    draftScope={draftScope}
                    draftId={`${setup.model.id}:${setup.choices.options?.effort ?? ''}`}
                    initialModel={setup.model.id}
                    initialEffort={setup.choices.options?.effort}
                    entry={setup.entry}
                    mode={mode}
                    setupDisabled={setupDisabled}
                    openSetup={openSetup}
                    onSetupOpenChange={setActiveSetup}
                    label={setup.label}
                    searchDefault={showSearchDefault && setup === firstSetup}
                    source={source}
                    selected={value?.agent === setup.entry.agent ? value : undefined}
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
          !visible.length &&
          !setups.length &&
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
  const entries = useAgentPickerInventoryEntries(inventory)
  return <AgentLaunchPickerMenu {...props} entries={entries} />
}
