import { useState } from 'react'
import { Zap } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { Toggle } from '@/components/ui/toggle'
import {
  isReadOnlySessionOptionValue,
  type SessionOptionDescriptor
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import {
  nativeChatSessionChoiceLabel,
  nativeChatSessionChoiceShortLabel,
  nativeChatSessionOptionLabel
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import { sayNativeChatSessionOptionTranslated as say } from './native-chat-session-option-labels-text'
import { NativeChatSessionOptionWriteGroup } from './NativeChatSessionOptionWriteGroup'
import { NativeChatEffortSlider } from './NativeChatEffortSlider'
import { KNOWN_EFFORT_LEVELS } from '../../../../../../../shared/agent-session/options/view/effort-level-order'
import { TEXT_ACTION_DEFAULT_MODEL } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-text-action'
import {
  chosenEffort,
  effortLevelUnderUltracode,
  effortSliderLevels,
  effortWithLevel,
  effortWithUltracode,
  splitEffort
} from '#shared/native-chat/input/session-options/native-chat-effort-levels'

const noEffortReason = (): string => say('noEffortLevels')
const effortDefault = (): string => translate('agentPicker.effortDefault', 'Default')

// The same names for every model, so switching models never moves the track; a longer reported name truncates.
const effortLabelSizers = (): string[] => [
  ...new Set([
    effortDefault(),
    ...[...KNOWN_EFFORT_LEVELS, 'persistent'].map((value) =>
      nativeChatSessionChoiceShortLabel({ value, label: value }, say, 'effort')
    ),
    '—'
  ])
]

/** The disabled full-length track for a model without levels, so every agent's row keeps one shape. */
export function NativeChatNoEffortSlider({ className }: { className?: string }): React.JSX.Element {
  return (
    <NativeChatEffortSlider
      stops={[]}
      value={undefined}
      onValueChange={() => {}}
      ariaLabel={say('effort')}
      emptyReason={noEffortReason()}
      labelSizers={effortLabelSizers()}
      className={className}
    />
  )
}

/** Keeps the Fast and Ultracode slots' width when an agent lacks them, so the track never changes length. */
export function NativeChatEffortChipPlaceholder({
  kind,
  className
}: {
  kind: 'fast' | 'ultracode'
  className?: string
}): React.JSX.Element {
  return (
    <span className={cn('invisible inline-flex', className)}>
      <Toggle variant="chip" size="xs" disabled tabIndex={-1}>
        {kind === 'fast' ? <Zap className="size-3" /> : null}
        {kind === 'fast' ? say('fast') : say('ultracode')}
      </Toggle>
    </span>
  )
}

/** Effort as a stepped slider, with Ultracode as its own chip. */
export function NativeChatEffortControl({
  descriptor,
  gone,
  busy,
  reason,
  longestLevelCount = 0,
  part,
  onSet
}: {
  descriptor: SessionOptionDescriptor
  gone: boolean
  busy: boolean
  reason: string | null
  /** Levels on the agent's longest list; every model's stops are spaced as if it had them all. */
  longestLevelCount?: number
  /** Each part renders in its own slot, so focus order follows the footer left to right. */
  part: 'slider' | 'ultracode'
  onSet: (value: string) => void
}): React.JSX.Element | null {
  const choices = descriptor.kind.type === 'select' ? descriptor.kind.choices : []
  const current =
    descriptor.kind.type === 'select' && !gone ? descriptor.kind.currentValue : undefined
  const inherited =
    descriptor.kind.type === 'select' && !gone ? descriptor.kind.inheritedValue : undefined
  const levels = effortSliderLevels(choices)
  const { stops, ultracode, ultracodeKeepsLevel } = levels
  const { level: chosenLevel, ultracode: ultracodeOn } = splitEffort(current)
  // Ultracode replaces the level here, so the slider only shows what turning it off returns to.
  const replaced = ultracodeOn && ultracode !== undefined && !ultracodeKeepsLevel
  const [remembered, setRemembered] = useState(chosenLevel)
  if (current !== undefined && !ultracodeOn && current !== remembered) {
    setRemembered(current)
  }
  // A single read-only level still shows on the track, as a disabled slider.
  const off = gone || !descriptor.settable || isReadOnlySessionOptionValue(descriptor)
  // In a launch draft no effort chosen means the agent's own default (its sentinel stop); a live
  // session that hasn't reported its effort stays unset.
  const level = replaced
    ? effortLevelUnderUltracode(stops, remembered)
    : (chosenLevel ??
      stops.find((stop) => stop.value === TEXT_ACTION_DEFAULT_MODEL)?.value ??
      inherited)
  // A current value outside the stops (set by Arguments) is announced by name, not as a level.
  const unsetChoice = ultracodeOn
    ? undefined
    : choices.find((choice) => choice.value === current && !stops.includes(choice))
  // A settled session that never reported its effort runs the agent's own default; say so rather
  // than a dash. Not while its levels are still loading, nor once the option is gone.
  const agentDefault =
    (descriptor.valueSource === 'unknown' || ultracodeOn) &&
    chosenLevel === undefined &&
    level === undefined &&
    !gone &&
    stops.length > 0 &&
    descriptor.disabledReason !== 'models-loading'
  const sliderStops = gone
    ? []
    : stops.map((choice) => ({
        value: choice.value,
        label: nativeChatSessionChoiceShortLabel(choice, say, descriptor.id),
        name: nativeChatSessionChoiceLabel(choice, say, descriptor.id)
      }))
  // Default is a stop the launch pickers add, so no listed model counts it.
  const defaultStops = stops.some((stop) => stop.value === TEXT_ACTION_DEFAULT_MODEL) ? 1 : 0
  const slider = (
    <NativeChatSessionOptionWriteGroup busy={busy} className="flex min-w-0 flex-1">
      <NativeChatEffortSlider
        stops={sliderStops}
        spots={longestLevelCount + defaultStops}
        value={level}
        onValueChange={(next) => onSet(effortWithLevel(levels, current, next))}
        ariaLabel={nativeChatSessionOptionLabel(descriptor, say)}
        emptyReason={reason ?? noEffortReason()}
        labelSizers={effortLabelSizers()}
        unsetLabel={
          unsetChoice
            ? nativeChatSessionChoiceLabel(unsetChoice, say, descriptor.id)
            : agentDefault
              ? undefined
              : stops.length && !gone
                ? say('notSet')
                : undefined
        }
        unsetText={agentDefault ? effortDefault() : undefined}
        disabled={off}
        dimmed={replaced}
        busy={busy}
      />
    </NativeChatSessionOptionWriteGroup>
  )
  const ultracodeSlot = ultracode ? (
    <NativeChatSessionOptionWriteGroup busy={busy} className="flex items-center">
      <Toggle
        variant="chip"
        size="xs"
        pressed={ultracodeOn}
        disabled={off}
        onPressedChange={(pressed) => {
          if (busy) {
            return
          }
          const next = effortWithUltracode(levels, chosenEffort(descriptor), pressed, remembered)
          if (next) {
            onSet(next)
          }
        }}
      >
        {say('ultracode')}
      </Toggle>
    </NativeChatSessionOptionWriteGroup>
  ) : null
  return part === 'slider' ? slider : ultracodeSlot
}
