import { useEffect, type ReactNode, type Ref } from 'react'
import type { CustomChatPicker } from './custom-chat-picker'
import { Check } from 'lucide-react'
import { nativeChatModelDuplicateNameDetails } from '#shared/native-chat/input/session-options/native-chat-model-duplicate-names'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { CommandEmpty, CommandGroup, CommandItem, CommandSeparator } from '@/components/ui/command'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { translateClaudeBuiltinModelDescription } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-claude-codex'
import { translateGrokBuiltinModelDescription } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-grok'
import { piModelProviderDetail } from './agent-launch-model-label'
import { AgentDefaultContextMenu } from './agent-combobox-items'
import { chatUnavailableLabel, entrySetupLabel } from './launch-menu/agent-menu-row-presentation'
import { HighlightedText } from '@/components/ui/highlighted-text'
import {
  AGENT_PICKER_SEARCH_LIMIT,
  agentPickerQueryNamesOtherAgent,
  agentPickerSearchPattern,
  filterAgentPickerEntries,
  searchAgentPickerModels,
  type AgentPickerSetup
} from '../../../../shared/agent-launch/picker/agent-launch-picker-search'
import {
  agentPickerPaneRowsCanGroup,
  orderAgentPickerAgentRows
} from '#shared/agent-launch/picker/agent-launch-picker-priority'
import type { MatchRange } from '../../../../shared/palette-match/normalized-text'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentMenuRowTooOld } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'

/** The choice the model list shows as a button beside its search. */
export const AGENT_SETTINGS_CHOICE = 'agent-settings'

/** A choice outside the built-in launch profiles, such as a custom chat or a blank terminal. */
export type AgentPickerChoice = {
  customChat?: CustomChatPicker
  id: string
  label: string
  icon?: ReactNode
  /** The same icon for places whose rows use another size. */
  iconAt?: (size: number) => ReactNode
  /** Whether a search lists it; by default its label holds every typed word. */
  matches?: (query: string) => boolean
  isDefault?: boolean
  onSetDefault?: () => void
  /** The form holds it now; the row shows a check. */
  checked?: boolean
  /** First in a form's dropdown, over the agent rail, rather than under the card. */
  leading?: boolean
  /** What it is, which search matches and shows beside it. */
  searchDetail?: string
  /** Too many to list: only a search shows it. */
  searchOnly?: boolean
  /** A bot or group, and what a bot runs on; one without its own model follows the user's chat default. */
  bot?: { runsOn?: string; usesChatDefault?: boolean }
  onSelect: () => void
}

export type CustomChatTab = AgentPickerChoice & {
  customChat: CustomChatPicker
  onSelect: (pickedModel?: boolean) => void
}

const choiceCheck = (checked: boolean | undefined) =>
  checked ? <Check className="ml-auto size-3.5 shrink-0 text-muted-foreground" /> : null

export type AgentLaunchSetupSearch = {
  entries: readonly AgentPickerEntry[]
  /** The agent tab open now; its matches lead, and the rest group under "Other agents". */
  paneAgent?: AgentPickerEntry['agent']
  /** The agent and model the form holds now, checked among the results. */
  current?: { agent: AgentPickerEntry['agent']; model?: string }
  /** `close` when Enter picked it. */
  onPick: (setup: AgentPickerSetup, close: boolean) => void
  /** An agent named by the search; `close` when Enter picked it. */
  onPickAgent: (entry: AgentPickerEntry, close: boolean) => void
  /** Lists only models; a typed agent name finds that agent's models. */
  modelsOnly?: boolean
  /** Rows under the card, which a search also lists. */
  choices?: readonly AgentPickerChoice[]
  /** Popovers use the command list for choices because they have no dropdown menu. */
  choicesInList?: boolean
  /** Choices a search lists ahead of those rows, shown elsewhere when not searching. */
  searchChoices?: readonly AgentPickerChoice[]
  chatTabs?: readonly CustomChatTab[]
  onClose?: () => void
  /** The agents the results list, for the rail to mark. */
  onMatches?: (agents: readonly string[]) => void
}

/** Runs cross-agent search over entries and choices, reporting matching agents to the rail. */
export function useAgentPickerSearch(
  search: AgentLaunchSetupSearch | undefined,
  query: string,
  selectCustom?: (tab: CustomChatTab, model?: CustomChatPicker['models'][number]) => void
) {
  const searching = Boolean(search && query.trim())
  const results =
    searching && search
      ? searchAgentPickerModels(search.entries, query, undefined, search.paneAgent)
      : []
  const matchedAgents =
    searching && search && !search.modelsOnly
      ? filterAgentPickerEntries(search.entries, query).filter(
          (candidate) => candidate.surfaces.length > 0 || candidate.rows.some(agentMenuRowTooOld)
        )
      : []
  const agentResults =
    search && matchedAgents.length
      ? orderAgentPickerAgentRows(search.entries, matchedAgents, query, search.paneAgent)
      : []
  const choices = search?.choices ?? []
  const choiceResults = searching
    ? [...(search?.searchChoices ?? []), ...choices].filter((choice) =>
        choiceMatches(choice, query)
      )
    : []
  const matches: string[] = []
  if (searching && search?.chatTabs && selectCustom) {
    const words = query.toLowerCase().trim().split(/\s+/)
    for (const tab of search.chatTabs) {
      const chat = tab.customChat
      const before = choiceResults.length
      if (choiceMatches(tab, query)) {
        choiceResults.push({ ...tab, onSelect: () => selectCustom(tab) })
      }
      const models = chat.modelDisabled ? [] : chat.models
      const details = nativeChatModelDuplicateNameDetails(
        models.map(({ id, label }) => ({ value: id, label })),
        (choice) => choice.label
      )
      for (const model of models) {
        if (choiceResults.length >= AGENT_PICKER_SEARCH_LIMIT) {
          break
        }
        const title = `${model.label} · ${tab.label}`
        const text = `${title} ${chat.agent} ${model.id}`.toLowerCase()
        if (words.every((word) => text.includes(word))) {
          choiceResults.push({
            id: `${tab.id}\u0000${model.id}`,
            icon: tab.icon,
            label: details.has(model.id) ? `${model.id} · ${title}` : title,
            checked: tab.checked && model.id === chat.model,
            onSelect: () => selectCustom(tab, model)
          })
        }
      }
      if (choiceResults.length > before) {
        matches.push(tab.id)
      }
    }
  }
  useReportAgentSearchMatches(results, agentResults, search?.onMatches, matches)
  const resultStart = results.find(
    (setup) =>
      setup.entry.agent === search?.current?.agent && setup.model.id === search.current.model
  )
  const startKey = !agentResults.length && resultStart ? setupRowKey(resultStart) : undefined
  // Why: the first result is what Enter picks; locking the highlight to an older current model
  // would keep Enter on the old model after a cross-agent search.
  const namedOtherAgent =
    searching && search
      ? agentPickerQueryNamesOtherAgent(search.entries, query, search.paneAgent)
      : false
  return {
    searching,
    results,
    agentResults,
    choices: search?.choicesInList ? [] : choices,
    listChoices: search?.choicesInList ? choices : [],
    choiceResults,
    startKey,
    namedOtherAgent
  }
}

/** Tells the rail which agents the search lists, once per change of that set. */
export function useReportAgentSearchMatches(
  results: readonly AgentPickerSetup[],
  agentResults: readonly AgentPickerEntry[],
  onMatches: ((agents: readonly string[]) => void) | undefined,
  custom: readonly string[] = []
) {
  const agents = [...results.map((setup) => setup.entry), ...agentResults].map((e) => e.agent)
  const key = [...new Set([...agents, ...custom])].join(' ')
  useEffect(() => onMatches?.(key ? key.split(' ') : []), [key, onMatches])
}

export const choiceMatches = (choice: AgentPickerChoice, query: string) => {
  if (choice.matches) {
    return choice.matches(query)
  }
  const label = choice.label.toLowerCase()
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every((word) => label.includes(word))
}

export const setupRowKey = (setup: AgentPickerSetup) =>
  `${setup.entry.agent}\u0000${setup.model.id}\u0000${setup.choices.options?.effort ?? ''}`

/** A search over every agent: named agents, then models and levels, then matching choices. */
export function AgentPickerSearchResults({
  agents,
  results,
  choices,
  current,
  paneAgent,
  namedOtherAgent = false,
  disabled,
  query,
  showLegacyTag = true,
  onPick,
  onPickAgent
}: {
  agents: readonly AgentPickerEntry[]
  results: readonly AgentPickerSetup[]
  choices: readonly AgentPickerChoice[]
  current?: AgentLaunchSetupSearch['current']
  paneAgent?: AgentLaunchSetupSearch['paneAgent']
  namedOtherAgent?: boolean
  disabled?: boolean
  query: string
  showLegacyTag?: boolean
  onPick: (setup: AgentPickerSetup) => void
  onPickAgent: (entry: AgentPickerEntry) => void
}) {
  const t = useTranslate()
  const pattern = agentPickerSearchPattern(query)
  const highlight = (text: string) => (
    <HighlightedText text={text} matchRanges={matchRanges(text, pattern)} />
  )
  const details = duplicateResultDetails(results, t)
  const renderAgentRow = (candidate: AgentPickerEntry) => (
    <CommandItem
      key={`agent\u0000${candidate.agent}`}
      value={`agent\u0000${candidate.agent}`}
      selection="palette"
      disabled={disabled || !candidate.surfaces.length}
      // Why: a click keeps focus in the search field when the pick leaves the picker open.
      onMouseDown={(event) => event.preventDefault()}
      onSelect={() => onPickAgent(candidate)}
    >
      <AgentVariantIcon agent={candidate.agent} size={14} className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{candidate.label}</span>
      {candidate.rows.some(agentMenuRowTooOld) ? (
        <span className="text-xs text-muted-foreground">{chatUnavailableLabel('too-old', t)}</span>
      ) : candidate.defaultSurface === 'chat' && entrySetupLabel(candidate) ? (
        <span className="text-xs text-muted-foreground">{entrySetupLabel(candidate)}</span>
      ) : null}
    </CommandItem>
  )
  const renderResultRow = (setup: AgentPickerSetup) => {
    const checked =
      setup.entry.agent === current?.agent &&
      setup.model.id === current.model &&
      !setup.choices.options?.effort
    const effort = setup.model.efforts.find(
      (choice) => choice.value === setup.choices.options?.effort
    )
    const label = [setup.model.label, effort?.label].filter(Boolean).join(' · ')
    const other = paneAgent !== undefined && setup.entry.agent !== paneAgent
    const slash = setup.model.id.lastIndexOf('/')
    const providerPath = slash > 0 ? setup.model.id.slice(0, slash) : undefined
    const piProvider = piModelProviderDetail(setup.entry, setup.model)
    const detail = details.get(setup)
    const source = [
      other ? setup.entry.label : undefined,
      detail || piProvider ? undefined : providerPath
    ]
      .filter(Boolean)
      .join(' · ')
    return (
      <CommandItem
        key={setupRowKey(setup)}
        title={
          source
            ? [setup.entry.label, setup.model.id, effort?.label].filter(Boolean).join(' · ')
            : piProvider
              ? `${label} ${piProvider}`
              : detail
                ? `${label} ${detail}`
                : label
        }
        value={setupRowKey(setup)}
        selection="palette"
        disabled={disabled}
        data-current={checked}
        // Why: a click keeps focus in the search field when the pick leaves the picker open.
        onMouseDown={(event) => event.preventDefault()}
        onSelect={() => onPick(setup)}
      >
        <AgentVariantIcon agent={setup.entry.agent} size={14} className="size-3.5 shrink-0" />
        {piProvider ? (
          <span className="flex min-w-0 flex-1 items-baseline" title={`${label} ${piProvider}`}>
            <span className="min-w-0 truncate">{highlight(setup.model.label)}</span>
            {effort ? (
              <span className="shrink-0 whitespace-pre">{highlight(` · ${effort.label}`)}</span>
            ) : null}
            <span className="ml-2 max-w-1/2 shrink-0 truncate text-xs text-muted-foreground">
              {piProvider}
            </span>
          </span>
        ) : (
          <span className="min-w-0 flex-1 truncate" title={detail ? `${label} ${detail}` : label}>
            {highlight(label)}
            {detail ? <span className="ml-2 text-xs text-muted-foreground">{detail}</span> : null}
          </span>
        )}
        {source ? (
          <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">
            {source}
          </span>
        ) : null}
        {showLegacyTag && setup.model.isLegacy ? (
          <span
            data-legacy-tag=""
            className="shrink-0 rounded-[4px] bg-foreground/7 px-[5px] py-px text-[10.5px] leading-[14px] text-muted-foreground"
          >
            {t('agentPicker.legacyTag', 'Legacy')}
          </span>
        ) : null}
        <span className="flex size-3.5 shrink-0 items-center justify-center">
          {checked ? <Check className="size-3.5 text-muted-foreground" /> : null}
        </span>
      </CommandItem>
    )
  }
  const paneAgents = paneAgent === undefined ? [] : agents.filter((a) => a.agent === paneAgent)
  const otherAgents = paneAgent === undefined ? [] : agents.filter((a) => a.agent !== paneAgent)
  const paneResults =
    paneAgent === undefined ? [] : results.filter((setup) => setup.entry.agent === paneAgent)
  const otherResults =
    paneAgent === undefined ? [] : results.filter((setup) => setup.entry.agent !== paneAgent)
  const hasPaneRows = paneAgents.length > 0 || paneResults.length > 0
  const hasOtherRows = otherAgents.length > 0 || otherResults.length > 0
  // Why: Case C (no active-tab match, no agent named) still labels other agents; Case A keeps its
  // named-agent order and badges instead of labelling the active tab as other.
  const showOtherAgents =
    paneAgent !== undefined &&
    hasOtherRows &&
    agentPickerPaneRowsCanGroup(agents, results, paneAgent, namedOtherAgent) &&
    (!namedOtherAgent || hasPaneRows)
  const choicesBlock =
    choices.length > 0 ? (
      <>
        {agents.length > 0 || results.length > 0 ? <CommandSeparator /> : null}
        <CommandGroup key="search-choices" variant="menu">
          <AgentPickerCommandChoices choices={choices} disabled={disabled} />
        </CommandGroup>
      </>
    ) : null
  if (showOtherAgents) {
    return (
      <div className="p-1">
        {hasPaneRows ? (
          <CommandGroup key="pane-agents" variant="menu">
            {paneAgents.map(renderAgentRow)}
            {paneResults.map(renderResultRow)}
          </CommandGroup>
        ) : null}
        <CommandGroup
          key="other-agents"
          variant="menu"
          heading={
            <span className="uppercase tracking-wider">
              {t('agentPicker.otherAgents', 'Other agents')}
            </span>
          }
        >
          {otherAgents.map(renderAgentRow)}
          {otherResults.map(renderResultRow)}
        </CommandGroup>
        {choicesBlock}
      </div>
    )
  }
  return (
    <div className="p-1">
      {agents.length > 0 || results.length > 0 ? (
        <CommandGroup key="search-results" variant="menu">
          {agents.map(renderAgentRow)}
          {results.map(renderResultRow)}
        </CommandGroup>
      ) : null}
      {choicesBlock}
    </div>
  )
}

export function AgentPickerCommandChoices({
  choices,
  disabled
}: {
  choices: readonly AgentPickerChoice[]
  disabled?: boolean
}) {
  return (
    <>
      {choices.map((choice) => (
        <CommandItem
          key={`choice\u0000${choice.id}`}
          value={`choice\u0000${choice.id}`}
          selection="palette"
          disabled={disabled}
          aria-current={choice.checked || undefined}
          onMouseDown={(event) => event.preventDefault()}
          onSelect={choice.onSelect}
        >
          {choice.icon}
          <span className="min-w-0 flex-1 truncate">{choice.label}</span>
          {choiceCheck(choice.checked)}
        </CommandItem>
      ))}
    </>
  )
}

const matchRanges = (text: string, pattern: RegExp | null): MatchRange[] =>
  pattern
    ? [...text.matchAll(pattern)].map((match) => ({
        start: match.index,
        end: match.index + match[0].length
      }))
    : []

/** One agent's results that share a visible name (one model from two providers) show their source. */
function duplicateResultDetails(
  results: readonly AgentPickerSetup[],
  t: Translate
): ReadonlyMap<AgentPickerSetup, string> {
  const key = (setup: AgentPickerSetup) =>
    `${setup.entry.agent}\u0000${setup.model.label}\u0000${setup.choices.options?.effort ?? ''}`
  const counts = new Map<string, number>()
  for (const setup of results) {
    counts.set(key(setup), (counts.get(key(setup)) ?? 0) + 1)
  }
  return new Map(
    results
      .filter((setup) => (counts.get(key(setup)) ?? 0) > 1)
      .map((setup) => {
        const rawDescription = setup.model.description?.trim()
        const description =
          setup.entry.agent === 'claude'
            ? translateClaudeBuiltinModelDescription(setup.model.id, rawDescription, t)
            : setup.entry.agent === 'grok'
              ? translateGrokBuiltinModelDescription(setup.model.id, rawDescription, t)
              : rawDescription
        return [setup, description || setup.model.id]
      })
  )
}

/** The full-width rows under the card (ArrowUp from the first goes back to the search), or over
 *  the agent tabs (`top`: ArrowDown or Tab from the last goes on to them), or the whole menu (`alone`). */
export function AgentPickerChoiceRows({
  ref,
  choices,
  disabled,
  top,
  alone,
  onLeaveUp,
  onLeaveDown
}: {
  ref?: Ref<HTMLDivElement>
  choices: readonly AgentPickerChoice[]
  disabled?: boolean
  top?: boolean
  alone?: boolean
  onLeaveUp?: () => void
  onLeaveDown?: () => void
}) {
  return (
    <div
      ref={ref}
      className={
        alone
          ? 'scrollbar-sleek overflow-y-auto p-1'
          : top
            ? 'shrink-0 border-b border-border p-1'
            : 'border-t border-border p-1'
      }
      onKeyDown={(event) => {
        const rows = event.currentTarget.querySelectorAll('[role^="menuitem"]')
        const leave =
          event.key === 'ArrowUp' && event.target === rows.item(0)
            ? onLeaveUp
            : (event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey)) &&
                event.target === rows.item(rows.length - 1)
              ? onLeaveDown
              : undefined
        if (leave) {
          event.preventDefault()
          event.stopPropagation()
          leave()
        }
      }}
    >
      {choices.map((choice) => (
        <AgentDefaultContextMenu
          key={choice.id}
          isDefault={choice.isDefault ?? false}
          onSetDefault={choice.onSetDefault}
        >
          <DropdownMenuItem
            disabled={disabled}
            onSelect={choice.onSelect}
            {...(choice.checked === undefined
              ? {}
              : { role: 'menuitemcheckbox', 'aria-checked': choice.checked })}
          >
            {choice.icon ? (
              <span className="flex size-4 shrink-0 items-center justify-center">
                {choice.iconAt?.(16) ?? choice.icon}
              </span>
            ) : null}
            <span className="min-w-0 truncate">{choice.label}</span>
            {choiceCheck(choice.checked)}
          </DropdownMenuItem>
        </AgentDefaultContextMenu>
      ))}
    </div>
  )
}

export const AgentPickerEmptySearch = ({
  mode,
  switcher,
  label
}: {
  mode: 'none' | 'search' | 'command'
  switcher: boolean
  label: string
}) =>
  mode === 'none' ? null : mode === 'command' ? (
    <CommandEmpty>{label}</CommandEmpty>
  ) : (
    <div
      className={
        switcher
          ? 'px-3 py-6 text-center text-[13px] leading-5 text-muted-foreground'
          : 'flex h-9 items-center px-2.5 text-xs text-muted-foreground'
      }
    >
      {label}
    </div>
  )

/** Back to the setup's search: its own, else the picker's shared one above the rail. */
export function focusSetupSearch(list: HTMLElement | null): void {
  ;(
    list?.querySelector<HTMLElement>('[cmdk-input]') ??
    list?.closest('[data-agent-launch-picker]')?.querySelector<HTMLElement>('[cmdk-input]')
  )?.focus({ preventScroll: true })
}
