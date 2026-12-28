import { useEffect, useState } from 'react'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { chatUnavailableLabel, entrySetupLabel } from './launch-menu/agent-menu-row-presentation'
import { optionEdit } from './AgentLaunchSetupFooter'
import { useAgentLaunchSetupState, useDemandSetupModelEfforts } from './agent-launch-setup-state'
import { NativeChatSessionOptionRows } from '../native-chat/session/options/controls/NativeChatSessionOptionRows'
import { NativeChatSessionSpeedButton } from '../native-chat/session/options/controls/NativeChatSessionSpeedButton'
import { sayNativeChatSessionOptionTranslated as say } from '../native-chat/session/options/controls/native-chat-session-option-labels-text'
import { effortSliderLevels } from '../native-chat/session/options/controls/native-chat-effort-levels'
import {
  isReadOnlySessionOptionValue,
  type SessionOptionDescriptor,
  type SessionOptionSelectChoice,
  type SessionOptionValue
} from '#shared/native-chat/input/native-chat-session-options'
import { nativeChatSessionChoiceLabel } from '#shared/native-chat/input/session-options/native-chat-session-option-labels'
import {
  loneFastTier,
  speedButtonTiers
} from '#shared/native-chat/input/session-options/native-chat-session-speed-tiers'
import type { AgentPickerEdit } from '#shared/agent-launch/picker/agent-launch-picker-edits'
import type {
  AgentPickerDraft,
  AgentPickerEntry,
  AgentPickerSurface
} from '#shared/agent-launch/picker/agent-launch-picker'

const NOT_PENDING: ReadonlySet<string> = new Set()

function Reasoning({
  descriptor,
  modelDefault,
  onSet
}: {
  descriptor: SessionOptionDescriptor
  /** The level the model runs at when none is chosen. */
  modelDefault: string | undefined
  onSet: (value: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (descriptor.kind.type !== 'select') {
    return null
  }
  const { choices, currentValue } = descriptor.kind
  const { stops, ultracode } = effortSliderLevels(choices)
  const levels = ultracode ? [...stops, ultracode] : stops
  const value = currentValue ?? modelDefault
  // Arguments can own the level, which is then named rather than offered.
  const current =
    choices.find((choice) => choice.value === value) ?? (levels.length ? null : choices[0])
  const label = t('agentPicker.reasoning', 'Reasoning')
  const index = levels.findIndex((level) => level.value === value)
  const levelName = (level: SessionOptionSelectChoice): string =>
    nativeChatSessionChoiceLabel(level, say, descriptor.id)
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span>{label}</span>
        <span className="truncate text-muted-foreground">
          {current ? levelName(current) : t('agentPicker.effortDefault', 'Default')}
        </span>
      </div>
      {levels.length > 1 ? (
        <Slider
          // As tall as its thumb, so a press beside the thin track counts. With no level chosen, a
          // thumb on the first stop would read as that level.
          className={cn('h-4', index === -1 && '[&_[data-slot=slider-thumb]]:opacity-0')}
          thumbLabels={[label]}
          thumbValueLabels={current ? [levelName(current)] : undefined}
          min={0}
          max={levels.length - 1}
          stops={levels.length}
          // -1 while unset, so picking the first level is still a change.
          value={[index]}
          disabled={!descriptor.settable || isReadOnlySessionOptionValue(descriptor)}
          onValueChange={([next]) => {
            const level = levels[next ?? 0]
            if (level && level.value !== value) {
              onSet(level.value)
            }
          }}
        />
      ) : null}
    </div>
  )
}

function SwitchRow({
  label,
  checked,
  disabled,
  onChange
}: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}): React.JSX.Element {
  return (
    <label className="flex h-6 items-center justify-between gap-2 text-xs">
      {label}
      <Switch size="compact" checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </label>
  )
}

function Speed({
  descriptor,
  onSet
}: {
  descriptor: SessionOptionDescriptor
  onSet: (value: SessionOptionValue) => void
}): React.JSX.Element | null {
  const { kind, settable } = descriptor
  if (kind.type === 'boolean') {
    return (
      <SwitchRow
        label={say('fastMode')}
        checked={kind.currentValue === true}
        disabled={!settable}
        onChange={onSet}
      />
    )
  }
  const speeds = speedButtonTiers(descriptor)
  if (!speeds) {
    return null
  }
  const fast = loneFastTier(speeds.tiers)
  return fast ? (
    <SwitchRow
      label={say('fastMode')}
      checked={kind.currentValue === fast.value}
      disabled={!settable}
      onChange={(on) => onSet(on ? fast.value : speeds.standard.value)}
    />
  ) : (
    <div className="flex h-7 items-center justify-between gap-2 text-xs">
      {say('speed')}
      <NativeChatSessionSpeedButton
        label={say('speed')}
        standard={speeds.standard}
        tiers={speeds.tiers}
        current={kind.currentValue}
        disabled={!settable}
        onSet={onSet}
      />
    </div>
  )
}

/** Why this agent can't chat here, or what its chat asks for first. */
function chatNote(entry: AgentPickerEntry, t: Translate): string | undefined {
  const refused = entry.rows.find((row) => row.kind === 'chat-unavailable')
  if (entry.surfaces.includes('chat')) {
    return entrySetupLabel(entry, t)
  }
  return refused?.kind === 'chat-unavailable' ? chatUnavailableLabel(refused.reason, t) : undefined
}

// Reading a model's levels can start its agent, so passing over a row must not.
const DWELL_MS = 300

function useDwelt(key: string): boolean {
  const [dwelt, setDwelt] = useState<string>()
  useEffect(() => {
    const timer = setTimeout(() => setDwelt(key), DWELL_MS)
    return () => clearTimeout(timer)
  }, [key])
  return dwelt === key
}

/** What can be changed about how a model starts; empty when nothing can. */
export function AgentModelPickerSetup({
  entry,
  draft,
  disabled,
  onEdit,
  onSurface,
  onDone
}: {
  entry: AgentPickerEntry
  draft: AgentPickerDraft
  disabled?: boolean
  onEdit: (edit: AgentPickerEdit) => void
  onSurface: (surface: AgentPickerSurface) => void
  onDone: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { currentModel, models, optionRows } = useAgentLaunchSetupState(
    entry,
    draft,
    disabled,
    false
  )
  const dwelt = useDwelt(`${entry.agent}\u0000${currentModel ?? ''}`)
  useDemandSetupModelEfforts(entry, dwelt ? currentModel : undefined)
  const model = models.find((candidate) => candidate.id === currentModel)
  const effort = optionRows.find(
    (row) => row.category === 'thought_level' && row.kind.type === 'select' && !row.action
  )
  const speed = optionRows.find((row) => row.id === 'fastMode' || row.id === 'serviceTier')
  const others = optionRows.filter((row) => row !== effort && row !== speed)
  const set = (option: SessionOptionDescriptor, value: SessionOptionValue): void => {
    const edit = optionEdit(entry, option, value, currentModel)
    if (edit) {
      onEdit(edit)
    }
  }
  const note = chatNote(entry, t)
  return (
    <div
      data-agent-model-setup=""
      className="flex shrink-0 flex-col gap-1.5 p-3 empty:hidden"
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.target as HTMLElement).role === 'slider') {
          event.preventDefault()
          onDone()
        }
      }}
    >
      {effort ? (
        <Reasoning
          descriptor={effort}
          modelDefault={model?.defaultEffort}
          onSet={(value) => set(effort, value)}
        />
      ) : null}
      {speed ? <Speed descriptor={speed} onSet={(value) => set(speed, value)} /> : null}
      {others.length ? (
        <NativeChatSessionOptionRows
          options={others}
          shownReason={null}
          pendingIds={NOT_PENDING}
          divided={false}
          layout="menu"
          onSet={set}
          onAction={() => {}}
        />
      ) : null}
      {entry.surfaces.length > 1 ? (
        <SwitchRow
          label={t('agentPicker.openInTerminal', 'Open in terminal')}
          checked={draft.surface === 'terminal'}
          disabled={disabled}
          onChange={(on) => onSurface(on ? 'terminal' : 'chat')}
        />
      ) : null}
      {note ? <p className="text-xs leading-4 text-muted-foreground">{note}</p> : null}
    </div>
  )
}
