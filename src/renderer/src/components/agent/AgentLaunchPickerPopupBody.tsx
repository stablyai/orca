import type { ComponentProps, JSX } from 'react'
import { AgentInstallOffers } from './AgentInstallOffers'
import { AgentLaunchPickerDropdown } from './AgentLaunchPickerDropdown'
import { AgentLaunchPickerMenu } from './AgentLaunchPickerMenu'
import { AgentModelPicker } from './AgentModelPicker'
import type { AgentPickerChoice } from './agent-picker-search-rows'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

type DropdownProps = ComponentProps<typeof AgentLaunchPickerDropdown>
type MenuProps = ComponentProps<typeof AgentLaunchPickerMenu>

export type AgentLaunchPickerPopupBodyProps = {
  view: 'offers' | 'dropdown' | 'menu'
  model: MenuProps['model']
  entries: DropdownProps['entries']
  /** Agent-only picks while the host resolves launch options. */
  pendingEntries?: DropdownProps['entries']
  pending: boolean
  agent: DropdownProps['agent']
  value: DropdownProps['value']
  draftForEntry: DropdownProps['draftForEntry']
  draftScope: DropdownProps['draftScope']
  disabled: DropdownProps['disabled']
  selectAgentOnTab: DropdownProps['selectAgentOnTab']
  browseOnTab: DropdownProps['browseOnTab']
  variant: DropdownProps['variant']
  modelPicker?: boolean
  /** The host has yet to say which agents it has. */
  loading?: boolean
  initialQuery: string
  /** Keeps what is typed before the agents are known, for the picker that replaces this menu. */
  onPendingQueryChange?: (query: string) => void
  searchInputRef: DropdownProps['searchInputRef']
  defaultAgent: DropdownProps['defaultAgent']
  onSetDefault: MenuProps['onSetDefault']
  onSelectAgent: (agent: AgentPickerEntry['agent']) => void
  onPick: DropdownProps['onPick']
  onClose: () => void
  shownSurface?: DropdownProps['shownSurface']
  choices: readonly AgentPickerChoice[] | undefined
  blankTerminal: AgentPickerChoice | null
  onSelectBlankTerminal: MenuProps['onSelectBlankTerminal']
  runLaunch: MenuProps['runLaunch']
}

/** The open picker's contents, split from the closed trigger so forms paint without them. */
export default function AgentLaunchPickerPopupBody(
  props: AgentLaunchPickerPopupBodyProps
): JSX.Element {
  const { model, entries, agent, value, draftForEntry, draftScope, disabled, onClose } = props
  const { choices, blankTerminal, initialQuery, searchInputRef, defaultAgent } = props
  // A search result or rail tile does not close the menu as a menu item does.
  const closing = (choice: AgentPickerChoice): AgentPickerChoice => ({
    ...choice,
    onSelect: () => {
      choice.onSelect()
      onClose()
    }
  })
  if (props.view === 'offers') {
    return (
      <AgentInstallOffers
        model={model}
        entries={entries}
        disabled={disabled}
        leadingChoices={[
          ...(blankTerminal ? [closing(blankTerminal)] : []),
          ...(choices?.map(closing) ?? [])
        ]}
        hideAgentSettings
      />
    )
  }
  if (props.view === 'dropdown' && props.modelPicker) {
    return (
      <AgentModelPicker
        entries={entries}
        agent={agent}
        value={value}
        draftScope={draftScope}
        disabled={disabled}
        loading={props.loading}
        initialQuery={initialQuery}
        searchInputRef={searchInputRef}
        choices={choices?.map(closing)}
        blankTerminal={blankTerminal ? closing(blankTerminal) : undefined}
        onSelectAgent={props.onSelectAgent}
        onPick={props.onPick}
        onClose={onClose}
      />
    )
  }
  if (props.view === 'dropdown') {
    return (
      <AgentLaunchPickerDropdown
        entries={entries}
        agent={agent}
        value={value}
        draftForEntry={draftForEntry}
        draftScope={draftScope}
        disabled={disabled}
        selectAgentOnTab={props.selectAgentOnTab}
        browseOnTab={props.browseOnTab}
        variant={props.variant}
        initialQuery={initialQuery}
        searchInputRef={searchInputRef}
        defaultAgent={defaultAgent}
        onSetDefault={props.onSetDefault}
        onPaneChange={props.onSelectAgent}
        onPick={props.onPick}
        onClose={onClose}
        shownSurface={props.shownSurface}
        choices={choices?.map(closing)}
        blankTerminal={blankTerminal ? closing(blankTerminal) : undefined}
      />
    )
  }
  return (
    <AgentLaunchPickerMenu
      draftScope={draftScope}
      model={model}
      entries={props.pendingEntries ?? entries}
      agent={agent}
      initialQuery={initialQuery}
      onQueryChange={props.onPendingQueryChange}
      searchInputRef={searchInputRef}
      choices={choices}
      onSelectBlankTerminal={props.onSelectBlankTerminal}
      value={value}
      draftForEntry={draftForEntry}
      mode="select"
      disabled={disabled}
      setupDisabled
      onSelectAgent={props.onSelectAgent}
      defaultAgent={defaultAgent}
      onSetDefault={props.pending ? undefined : props.onSetDefault}
      runLaunch={props.runLaunch}
    />
  )
}
