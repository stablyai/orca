import type { KeyboardEvent } from 'react'
import { MessageSquare, SquareTerminal } from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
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
  type SessionOptionValue
} from '#shared/native-chat/input/native-chat-session-options'
import {
  nativeChatSessionChoiceLabel,
  nativeChatSessionChoiceShortLabel
} from '#shared/native-chat/input/session-options/native-chat-session-option-labels'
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

type Segment<T extends string> = {
  value: T
  label: string
  name?: string
  icon?: React.ReactNode
  disabled?: boolean
}

/** One choice of a few, side by side: arrows change it and Enter keeps it. */
function Segments<T extends string>({
  label,
  segments,
  value,
  disabled,
  className,
  onChoose,
  onDone,
  ...rest
}: {
  label: string
  segments: readonly Segment<T>[]
  value: T | undefined
  disabled?: boolean
  className: string
  onChoose: (value: T) => void
  onDone: () => void
  'data-agent-model-effort'?: string
}): React.JSX.Element {
  const choose = (next: string): void => {
    const segment = segments.find((candidate) => candidate.value === next)
    if (segment && !segment.disabled && next !== value) {
      onChoose(segment.value)
    }
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Enter') {
      event.preventDefault()
      onDone()
      return
    }
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (step) {
      const open = segments.filter((segment) => !segment.disabled)
      const next = open[open.findIndex((segment) => segment.value === value) + step]
      if (next) {
        choose(next.value)
      }
    }
  }
  return (
    <ToggleGroup
      {...rest}
      type="single"
      variant="segmented-card"
      size="xs"
      density="compact"
      loop={false}
      className={className}
      aria-label={label}
      value={value ?? ''}
      disabled={disabled}
      onValueChange={choose}
      onKeyDown={onKeyDown}
    >
      {segments.map((segment) => (
        <ToggleGroupItem
          key={segment.value}
          value={segment.value}
          aria-label={segment.name}
          disabled={segment.disabled}
          className="flex-auto gap-1.5 data-[spacing=0]:rounded-sm"
        >
          {segment.icon}
          <span className="truncate">{segment.label}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

function Effort({
  descriptor,
  modelDefault,
  onSet,
  onDone
}: {
  descriptor: SessionOptionDescriptor
  /** The level the model runs at when none is chosen. */
  modelDefault: string | undefined
  onSet: (value: string) => void
  onDone: () => void
}): React.JSX.Element | null {
  if (descriptor.kind.type !== 'select') {
    return null
  }
  const { choices, currentValue } = descriptor.kind
  const { stops, ultracode } = effortSliderLevels(choices)
  const levels = ultracode ? [...stops, ultracode] : stops
  if (!levels.length) {
    // Arguments own the level, so it is named rather than offered.
    const [owner] = choices
    return owner ? (
      <p className="px-1.5 text-xs leading-5 text-muted-foreground">
        {`${say('effort')}: ${nativeChatSessionChoiceLabel(owner, say, descriptor.id)}`}
      </p>
    ) : null
  }
  return (
    <Segments
      data-agent-model-effort=""
      label={say('effort')}
      className="flex w-full"
      value={currentValue ?? modelDefault}
      disabled={!descriptor.settable || isReadOnlySessionOptionValue(descriptor)}
      segments={levels.map((level) => ({
        value: level.value,
        label: nativeChatSessionChoiceShortLabel(level, say, descriptor.id),
        name: nativeChatSessionChoiceLabel(level, say, descriptor.id)
      }))}
      onChoose={onSet}
      onDone={onDone}
    />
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
  const toggle = (label: string, checked: boolean, set: (on: boolean) => void) => (
    <label className="flex h-7 items-center gap-2 px-1.5 text-xs">
      {label}
      <Switch size="compact" checked={checked} disabled={!settable} onCheckedChange={set} />
    </label>
  )
  if (kind.type === 'boolean') {
    return toggle(say('fast'), kind.currentValue === true, onSet)
  }
  const speeds = speedButtonTiers(descriptor)
  if (!speeds) {
    return null
  }
  const fast = loneFastTier(speeds.tiers)
  return fast ? (
    toggle(say('fast'), kind.currentValue === fast.value, (on) =>
      onSet(on ? fast.value : speeds.standard.value)
    )
  ) : (
    <NativeChatSessionSpeedButton
      label={say('speed')}
      standard={speeds.standard}
      tiers={speeds.tiers}
      current={kind.currentValue}
      disabled={!settable}
      onSet={onSet}
    />
  )
}

/** Why one side of Chat / Terminal is off for this agent here, or what its chat asks for first. */
function surfaceNote(entry: AgentPickerEntry, t: Translate): string | undefined {
  const refused = entry.rows.find((row) => row.kind === 'chat-unavailable')
  if (!entry.surfaces.includes('chat')) {
    return refused?.kind === 'chat-unavailable'
      ? chatUnavailableLabel(refused.reason, t)
      : undefined
  }
  return (
    entrySetupLabel(entry, t) ??
    (entry.surfaces.includes('terminal')
      ? undefined
      : t('agentPicker.terminalNotInstalled', '{{agent}}’s terminal version isn’t installed', {
          agent: entry.label
        }))
  )
}

/** What the checked model starts with: its effort, where it opens and its speed. */
export function AgentModelPickerFooter({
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
  useDemandSetupModelEfforts(entry, currentModel)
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
  const note = surfaceNote(entry, t)
  const terminalOnly = !entry.surfaces.includes('chat') && !note
  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-t border-border p-2">
      {effort ? (
        <Effort
          descriptor={effort}
          modelDefault={models.find((model) => model.id === currentModel)?.defaultEffort}
          onSet={(value) => set(effort, value)}
          onDone={onDone}
        />
      ) : null}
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
      <div className="flex min-h-7 items-center justify-between gap-3">
        {terminalOnly ? (
          <span className="flex min-w-0 items-center gap-1.5 px-1.5 text-xs text-muted-foreground">
            <SquareTerminal className="size-3.5 shrink-0" />
            <span className="truncate">
              {t('agentPicker.opensInTerminal', 'Opens in a terminal')}
            </span>
          </span>
        ) : (
          <Segments
            label={t('agentPicker.openIn', 'Open in')}
            className="flex w-44"
            value={draft.surface}
            disabled={disabled}
            segments={[
              {
                value: 'chat',
                label: t('agentPicker.surfaceChat', 'Chat'),
                icon: <MessageSquare className="size-3.5" />,
                disabled: !entry.surfaces.includes('chat')
              },
              {
                value: 'terminal',
                label: t('agentPicker.surfaceTerminal', 'Terminal'),
                icon: <SquareTerminal className="size-3.5" />,
                disabled: !entry.surfaces.includes('terminal')
              }
            ]}
            onChoose={onSurface}
            onDone={onDone}
          />
        )}
        {speed ? <Speed descriptor={speed} onSet={(value) => set(speed, value)} /> : null}
      </div>
      {note ? <p className="px-1.5 text-xs leading-4 text-muted-foreground">{note}</p> : null}
    </div>
  )
}
