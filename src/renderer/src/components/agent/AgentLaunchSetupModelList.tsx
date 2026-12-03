import { Check } from 'lucide-react'
import { CommandGroup, CommandItem } from '@/components/ui/command'
import { AgentLaunchTextModelDefault } from './AgentLaunchTextModelDefault'
import { AgentPickerLegacyModelsToggle } from './AgentPickerLegacyModelsToggle'
import {
  choiceSectionKey,
  choiceSections
} from '../../../../shared/native-chat/input/session-options/native-chat-choice-sections'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentPickerEdit } from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import type { AgentLaunchSetupModelRow } from './agent-launch-setup-option-rows'

/** The agent's listed models, headed per provider, with the text default and legacy folder as controls. */
export function AgentLaunchSetupModelList({
  entry,
  rows,
  legacyRows,
  legacyCount,
  legacyExpanded,
  currentModel,
  modelInArguments,
  modelDisabled,
  disabled,
  onPickModel,
  onToggleLegacy
}: {
  entry: AgentPickerEntry
  rows: readonly AgentLaunchSetupModelRow[]
  legacyRows: readonly AgentLaunchSetupModelRow[]
  legacyCount: number
  legacyExpanded: boolean
  currentModel: string | undefined
  modelInArguments: boolean
  modelDisabled: boolean | undefined
  disabled: boolean | undefined
  onPickModel: (edit: AgentPickerEdit) => void
  onToggleLegacy: () => void
}): React.JSX.Element {
  const sections = choiceSections(rows)
  const grouped = sections.length > 1
  const renderRow = (model: AgentLaunchSetupModelRow) => {
    const current = model.unlisted || (currentModel === model.id && !modelInArguments)
    return (
      <CommandItem
        key={model.id}
        value={model.id}
        keywords={[model.label, model.group ?? '']}
        selection="palette"
        disabled={modelDisabled}
        data-current={current}
        onSelect={() =>
          model.unlisted || onPickModel({ kind: 'choice', patch: { model: model.id } })
        }
      >
        <span className="min-w-0 flex-1 truncate">{model.label}</span>
        {/* cmdk hides its headings from screen readers, so the row carries its provider too. */}
        {grouped && model.group ? <span className="sr-only">{model.group}</span> : null}
        <span className="flex size-3.5 shrink-0 items-center justify-center">
          {current ? <Check className="size-3.5 text-muted-foreground" /> : null}
        </span>
      </CommandItem>
    )
  }
  const textDefault = (
    <AgentLaunchTextModelDefault
      entry={entry}
      disabled={modelDisabled}
      modelInArguments={modelInArguments}
      onSelect={onPickModel}
    />
  )
  const legacyToggle = (
    <AgentPickerLegacyModelsToggle
      total={legacyCount}
      expanded={legacyExpanded}
      disabled={disabled}
      selection="palette"
      onToggle={onToggleLegacy}
    />
  )
  if (!grouped) {
    return (
      <CommandGroup>
        {/* One keyed array, so a row moving between sections keeps its highlight. */}
        {textDefault}
        {sections[0].choices.map(renderRow)}
        {legacyRows.map(renderRow)}
        {legacyToggle}
      </CommandGroup>
    )
  }
  return (
    <>
      <CommandGroup>{textDefault}</CommandGroup>
      {sections.map((section) => (
        <CommandGroup key={choiceSectionKey(section)} heading={section.heading}>
          {section.choices.map(renderRow)}
        </CommandGroup>
      ))}
      {/* Rows folded under More models keep their place below the headings. */}
      <CommandGroup>
        {legacyRows.map(renderRow)}
        {legacyToggle}
      </CommandGroup>
    </>
  )
}
