import { useEffect, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { chatUnavailableLabel, entrySetupLabel } from './launch-menu/agent-menu-row-presentation'
import { optionEdit } from './AgentLaunchSetupFooter'
import { useAgentLaunchSetupState, useDemandSetupModelEfforts } from './agent-launch-setup-state'
import { NativeChatSessionOptionRows } from '../native-chat/session/options/controls/NativeChatSessionOptionRows'
import { NativeChatSessionSpeedButton } from '../native-chat/session/options/controls/NativeChatSessionSpeedButton'
import { sayNativeChatSessionOptionTranslated as say } from '../native-chat/session/options/controls/native-chat-session-option-labels-text'
import {
  effortLevelUnderUltracode,
  effortSliderLevels,
  ULTRACODE_EFFORT
} from '../native-chat/session/options/controls/native-chat-effort-levels'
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

const SETUP_ENTER_KEEP_SELECTOR = 'input, textarea, [aria-haspopup="menu"], [role^="menuitem"]'

/** Enter closes the picker from setup controls (sliders, switches, panel), except nested menus/inputs. */
export function handleModelPickerSetupEnter(event: KeyboardEvent, onDone: () => void): void {
  if (event.key !== 'Enter' || isImeOwnedKeyboardEvent(event)) {
    return
  }
  if (event.target instanceof Element && event.target.closest(SETUP_ENTER_KEEP_SELECTOR)) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  onDone()
}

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
  const [remembered, setRemembered] = useState<string>()
  if (descriptor.kind.type !== 'select') {
    return null
  }
  const { choices, currentValue } = descriptor.kind
  const { stops: levels, ultracode } = effortSliderLevels(choices)
  const active = currentValue ?? modelDefault
  const ultracodeOn = active === ULTRACODE_EFFORT
  const underlying = effortLevelUnderUltracode(levels, remembered)
  const value = ultracodeOn ? underlying : active
  const disabled = !descriptor.settable || isReadOnlySessionOptionValue(descriptor)
  // Arguments can own the level, which is then named rather than offered.
  const current =
    choices.find((choice) => choice.value === value) ?? (levels.length ? null : choices[0])
  const label = t('agentPicker.reasoning', 'Reasoning')
  const index = levels.findIndex((level) => level.value === value)
  const levelName = (level: SessionOptionSelectChoice): string =>
    nativeChatSessionChoiceLabel(level, say, descriptor.id)
  return (
    <>
      <div className="flex items-baseline justify-between gap-3 pt-0.5 text-xs">
        <span className="font-medium">{label}</span>
        <span className="truncate text-muted-foreground">
          {current ? levelName(current) : t('agentPicker.effortDefault', 'Default')}
        </span>
      </div>
      {levels.length > 1 ? (
        <Slider
          className="mt-2 mb-2.5 h-5 last:mb-0 [&_[data-slot=slider-track]]:h-3"
          // An unset level shouldn't look like the first stop.
          hideThumb={index === -1}
          thumbLabels={[label]}
          thumbValueLabels={current ? [levelName(current)] : undefined}
          min={0}
          max={levels.length - 1}
          stops={levels.length}
          // -1 while unset, so picking the first level is still a change.
          value={[index]}
          disabled={disabled}
          onValueChange={([next]) => {
            const level = levels[next ?? 0]
            if (level && level.value !== active) {
              onSet(level.value)
            }
          }}
        />
      ) : null}
      {ultracode ? (
        <SwitchRow
          label={levelName(ultracode)}
          checked={ultracodeOn}
          disabled={disabled || !underlying}
          onChange={(on) => {
            if (on) {
              setRemembered(value)
              onSet(ultracode.value)
            } else if (underlying) {
              onSet(underlying)
            }
          }}
        />
      ) : null}
    </>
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
    <label className="flex min-h-6 cursor-pointer items-center justify-between gap-2 text-xs">
      {label}
      <Switch
        size="compact"
        className="h-3 w-5"
        thumbClassName="size-2 data-[state=checked]:translate-x-2"
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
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
        current={
          kind.currentValue ??
          (descriptor.valueSource === 'default' && settable ? speeds.standard.value : undefined)
        }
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
  const speed = optionRows.find(
    (row) =>
      (row.id === 'fastMode' && row.kind.type === 'boolean') || speedButtonTiers(row) !== null
  )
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
      className="flex shrink-0 flex-col px-2.5 py-2 empty:hidden"
      onKeyDownCapture={(event) => handleModelPickerSetupEnter(event, onDone)}
    >
      {effort ? (
        <Reasoning
          key={JSON.stringify([entry.agent, currentModel, draft.surface])}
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

/** Places the setup beside the anchor row in a popover, or stacked under the list when narrow. */
export function AgentModelPickerSetupDock({
  beside,
  anchorRef,
  anchorKey,
  label,
  hasQuery,
  onClose,
  children
}: {
  beside: boolean
  anchorRef: RefObject<HTMLDivElement | null>
  /** Changes whenever the anchored row changes so React Compiler re-renders PopoverAnchor. */
  anchorKey: string | undefined
  label: string | undefined
  hasQuery: boolean
  onClose: () => void
  children: ReactNode
}): React.JSX.Element | null {
  if (beside) {
    return (
      <Popover open={children !== null}>
        <PopoverAnchor virtualRef={anchorRef} data-anchor={anchorKey} />
        <PopoverContent
          tone="menu"
          side="right"
          align="start"
          alignOffset={-6}
          sideOffset={12}
          collisionPadding={8}
          className="z-[70] w-52 has-[[data-agent-model-setup]:empty]:hidden"
          aria-label={label}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onKeyDownCapture={(event) => handleModelPickerSetupEnter(event, onClose)}
          // It is part of the menu, whose first Escape clears the search.
          onEscapeKeyDown={(event) => {
            event.preventDefault()
            if (!hasQuery) {
              onClose()
            }
          }}
        >
          {children}
        </PopoverContent>
      </Popover>
    )
  }
  return children ? (
    <div className="shrink-0 border-t border-border has-[[data-agent-model-setup]:empty]:hidden">
      {children}
    </div>
  ) : null
}
