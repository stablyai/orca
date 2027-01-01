import { useState } from 'react'
import { Check, Workflow, Zap } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Switch } from '@/components/ui/switch'
import { useScrollRevealScrollbar } from '../launch-picker/agent-picker-rail-scroll'
import { NativeChatSessionOptionRows } from '../../native-chat/session/options/controls/NativeChatSessionOptionRows'
import { NativeChatSessionSpeedButton } from '../../native-chat/session/options/controls/NativeChatSessionSpeedButton'
import { sayNativeChatSessionOptionTranslated as say } from '../../native-chat/session/options/controls/native-chat-session-option-labels-text'
import {
  effortLevelUnderUltracode,
  effortSliderLevels,
  ULTRACODE_EFFORT
} from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import {
  isReadOnlySessionOptionValue,
  type SessionOptionDescriptor,
  type SessionOptionValue
} from '#shared/native-chat/input/native-chat-session-options'
import {
  nativeChatSessionChoiceLabel,
  nativeChatSessionOptionDisabledReason
} from '#shared/native-chat/input/session-options/native-chat-session-option-labels'
import {
  loneFastTier,
  speedButtonTiers
} from '#shared/native-chat/input/session-options/native-chat-session-speed-tiers'
import { TEXT_ACTION_DEFAULT_MODEL } from '#shared/agent-launch/picker/agent-launch-picker-text-action'

const isEffortLevels = (descriptor: SessionOptionDescriptor): boolean =>
  descriptor.category === 'thought_level' && descriptor.kind.type === 'select' && !descriptor.action

const isSpeed = (descriptor: SessionOptionDescriptor): boolean =>
  !descriptor.action &&
  ((descriptor.kind.type === 'boolean' && descriptor.id === 'fastMode') ||
    speedButtonTiers(descriptor) !== null)

const ROW =
  'flex h-7 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-[13px] outline-none transition-colors hover:bg-foreground/6 focus-visible:bg-foreground/6 disabled:pointer-events-none disabled:opacity-45'

/** The picker's effort column: one radio row per level, then Fast and Ultracode as switches. */
export function AgentLaunchEffortColumn({
  options,
  unpicked = false,
  onSet
}: {
  options: readonly SessionOptionDescriptor[]
  /** The form holds another agent, so no level shows as chosen. */
  unpicked?: boolean
  onSet: (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => void
}): React.JSX.Element {
  const effort = options.find(isEffortLevels)
  const speed = options.filter(isSpeed)
  const ultracode = options.find((option) => option.id === ULTRACODE_EFFORT)
  const rest = options.filter(
    (option) => !isEffortLevels(option) && !isSpeed(option) && option !== ultracode
  )
  const scrollReveal = useScrollRevealScrollbar()
  return (
    <div
      {...scrollReveal}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto p-1 scrollbar-sleek"
    >
      <div className="px-2 pt-1 pb-1 text-xs font-medium text-muted-foreground">
        {say('effort')}
      </div>
      {effort ? (
        <EffortLevels
          descriptor={effort}
          unpicked={unpicked}
          onSet={(value) => onSet(effort, value)}
        />
      ) : (
        <p className="px-2 py-1 text-xs leading-5 text-muted-foreground">{say('noEffortLevels')}</p>
      )}
      {ultracode?.kind.type === 'boolean' ? (
        <SwitchRow
          icon={<Workflow className="size-3.5" />}
          label={say('ultracode')}
          checked={ultracode.kind.currentValue && !unpicked}
          disabled={!ultracode.settable}
          className="mt-1 border-t border-border pt-1"
          onChange={(on) => onSet(ultracode, on)}
        />
      ) : null}
      {speed.length ? (
        <div className="mt-1 flex flex-col gap-px border-t border-border pt-1">
          {speed.map((descriptor) => (
            <SpeedRow
              key={descriptor.id}
              descriptor={descriptor}
              onSet={(value) => onSet(descriptor, value)}
            />
          ))}
        </div>
      ) : null}
      {rest.length ? (
        <div className="mt-1 border-t border-border pt-1">
          <NativeChatSessionOptionRows
            options={rest}
            shownReason={null}
            pendingIds={new Set()}
            divided={false}
            layout="menu"
            onSet={onSet}
            onAction={() => {}}
          />
        </div>
      ) : null}
    </div>
  )
}

function EffortLevels({
  descriptor,
  unpicked,
  onSet
}: {
  descriptor: SessionOptionDescriptor
  unpicked: boolean
  onSet: (value: string) => void
}): React.JSX.Element {
  const choices = descriptor.kind.type === 'select' ? descriptor.kind.choices : []
  const current = descriptor.kind.type === 'select' ? descriptor.kind.currentValue : undefined
  const { stops, ultracode } = effortSliderLevels(choices)
  const ultracodeOn = current === ULTRACODE_EFFORT
  // The level Ultracode hands back when switched off.
  const [remembered, setRemembered] = useState(current)
  if (current !== undefined && !ultracodeOn && current !== remembered) {
    setRemembered(current)
  }
  const off = !descriptor.settable || isReadOnlySessionOptionValue(descriptor)
  const level = ultracodeOn
    ? effortLevelUnderUltracode(stops, remembered)
    : (current ?? stops.find((stop) => stop.value === TEXT_ACTION_DEFAULT_MODEL)?.value)
  const reason = nativeChatSessionOptionDisabledReason(descriptor.disabledReason, say)
  // A value no row offers, e.g. effort set by Arguments, is named rather than left unchecked.
  const unlisted =
    ultracodeOn || unpicked
      ? undefined
      : choices.find((choice) => choice.value === current && !stops.includes(choice))
  return (
    <>
      {unlisted ? (
        <p className="px-2 pb-1 text-xs leading-5 text-muted-foreground">
          {nativeChatSessionChoiceLabel(unlisted, say, descriptor.id)}
        </p>
      ) : null}
      {off && reason ? (
        <p className="px-2 pb-1 text-xs leading-5 text-muted-foreground">{reason}</p>
      ) : null}
      {stops.length ? (
        <div role="radiogroup" aria-label={say('effort')} className="flex flex-col gap-px">
          {stops.map((stop) => {
            const checked = stop.value === level && !ultracodeOn && !unpicked
            return (
              <button
                key={stop.value}
                type="button"
                role="radio"
                aria-checked={checked}
                disabled={off}
                // Dimmed, not locked: picking a level also leaves Ultracode, as the slider did.
                className={cn(
                  ROW,
                  checked && 'bg-foreground/8',
                  ultracodeOn && !unpicked && 'opacity-60'
                )}
                onClick={() => onSet(stop.value)}
              >
                <span className="min-w-0 flex-1 truncate">
                  {nativeChatSessionChoiceLabel(stop, say, descriptor.id)}
                </span>
                {checked ? <Check className="size-3.5 shrink-0" /> : null}
              </button>
            )
          })}
        </div>
      ) : (
        <p className="px-2 py-1 text-xs leading-5 text-muted-foreground">{say('noEffortLevels')}</p>
      )}
      {ultracode ? (
        <SwitchRow
          icon={<Workflow className="size-3.5" />}
          label={nativeChatSessionChoiceLabel(ultracode, say, descriptor.id)}
          checked={ultracodeOn && !unpicked}
          disabled={off}
          className="mt-1 border-t border-border pt-1"
          onChange={(on) => {
            const back = effortLevelUnderUltracode(stops, remembered)
            if (on) {
              onSet(ULTRACODE_EFFORT)
            } else if (back) {
              onSet(back)
            }
          }}
        />
      ) : null}
    </>
  )
}

function SpeedRow({
  descriptor,
  onSet
}: {
  descriptor: SessionOptionDescriptor
  onSet: (value: SessionOptionValue) => void
}): React.JSX.Element | null {
  const off = !descriptor.settable
  if (descriptor.kind.type === 'boolean') {
    return (
      <SwitchRow
        icon={<Zap className={cn('size-3.5', descriptor.kind.currentValue && 'fill-current')} />}
        label={say('fast')}
        checked={descriptor.kind.currentValue}
        disabled={off}
        onChange={onSet}
      />
    )
  }
  const tiers = speedButtonTiers(descriptor)
  if (!tiers || descriptor.kind.type !== 'select') {
    return null
  }
  const current = descriptor.kind.currentValue
  const only = loneFastTier(tiers.tiers)
  if (only) {
    return (
      <SwitchRow
        icon={<Zap className={cn('size-3.5', current === only.value && 'fill-current')} />}
        label={nativeChatSessionChoiceLabel(only, say, 'serviceTier')}
        checked={current === only.value}
        disabled={off}
        onChange={(on) => onSet(on ? only.value : tiers.standard.value)}
      />
    )
  }
  // Several tiers keep their list button; a switch can't pick between them.
  return (
    <div className="flex h-7 items-center gap-2 px-2 text-[13px]">
      <span className="flex-1 text-muted-foreground">{say('speed')}</span>
      <NativeChatSessionSpeedButton
        label={say('speed')}
        standard={tiers.standard}
        tiers={tiers.tiers}
        current={current}
        disabled={off}
        onSet={onSet}
      />
    </div>
  )
}

function SwitchRow({
  icon,
  label,
  checked,
  disabled,
  className,
  onChange
}: {
  icon: React.ReactNode
  label: string
  checked: boolean
  disabled?: boolean
  className?: string
  onChange: (checked: boolean) => void
}): React.JSX.Element {
  return (
    <div className={className}>
      <label className={cn(ROW, 'cursor-pointer', disabled && 'pointer-events-none opacity-45')}>
        <span className="text-muted-foreground">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <Switch size="compact" checked={checked} disabled={disabled} onCheckedChange={onChange} />
      </label>
    </div>
  )
}
