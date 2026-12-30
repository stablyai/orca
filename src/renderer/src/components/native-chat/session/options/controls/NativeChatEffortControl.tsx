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
  nativeChatSessionOptionLabel,
  selectedNativeChatChoice
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import { sayNativeChatSessionOptionTranslated as say } from './native-chat-session-option-labels-text'
import { NativeChatSessionOptionWriteGroup } from './NativeChatSessionOptionWriteGroup'
import { NativeChatEffortSlider } from './NativeChatEffortSlider'
import { KNOWN_EFFORT_LEVELS } from '../../../../../../../shared/agent-session/options/view/effort-level-order'
import { TEXT_ACTION_DEFAULT_MODEL } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-text-action'
import {
  effortLevelUnderUltracode,
  effortSliderLevels,
  ULTRACODE_EFFORT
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
  const { stops, ultracode } = effortSliderLevels(choices)
  const ultracodeOn = current === ULTRACODE_EFFORT
  const [remembered, setRemembered] = useState(current)
  if (current !== undefined && !ultracodeOn && current !== remembered) {
    setRemembered(current)
  }
  // A single read-only level still shows on the track, as a disabled slider.
  const off = gone || !descriptor.settable || isReadOnlySessionOptionValue(descriptor)
  // With one level, already set, there is nothing to slide to.
  const onlyLevel = !ultracodeOn && stops.length === 1 && stops[0]?.value === current
  // In a launch draft no effort chosen means the agent's own default (its sentinel stop); a live
  // session that hasn't reported its effort stays unset.
  const level = ultracodeOn
    ? effortLevelUnderUltracode(stops, remembered)
    : (current ?? stops.find((stop) => stop.value === TEXT_ACTION_DEFAULT_MODEL)?.value)
  // Label an unlisted current value without making it a writable slider stop.
  const unsetChoice =
    current && !ultracodeOn && !stops.some((stop) => stop.value === current)
      ? selectedNativeChatChoice(descriptor)
      : undefined
  // A settled session that never reported its effort runs the agent's own default; say so rather
  // than a dash. Not while its levels are still loading, nor once the option is gone.
  const agentDefault =
    descriptor.valueSource === 'unknown' &&
    current === undefined &&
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
        onValueChange={onSet}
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
        unsetText={
          unsetChoice && !choices.some((choice) => choice.value === current)
            ? nativeChatSessionChoiceShortLabel(unsetChoice, say, descriptor.id)
            : agentDefault
              ? effortDefault()
              : undefined
        }
        disabled={off || onlyLevel}
        dimmed={ultracodeOn}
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
          const next = pressed ? ULTRACODE_EFFORT : effortLevelUnderUltracode(stops, remembered)
          if (next) {
            onSet(next)
          }
        }}
      >
        {nativeChatSessionChoiceLabel(ultracode, say, descriptor.id)}
      </Toggle>
    </NativeChatSessionOptionWriteGroup>
  ) : null
  return part === 'slider' ? slider : ultracodeSlot
}
