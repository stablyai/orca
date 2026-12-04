import { useState } from 'react'
import { Zap } from 'lucide-react'
import { cn } from '@/lib/class-names'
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
import {
  effortLevelUnderUltracode,
  effortSliderLevels,
  ULTRACODE_EFFORT
} from './native-chat-effort-levels'

const noEffortReason = (): string => say('noEffortLevels')

/** The disabled full-length track for a model without levels, so every agent's row keeps one shape. */
export function NativeChatNoEffortSlider({ className }: { className?: string }): React.JSX.Element {
  return (
    <NativeChatEffortSlider
      stops={[]}
      value={undefined}
      onValueChange={() => {}}
      ariaLabel={say('effort')}
      emptyReason={noEffortReason()}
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

/**
 * Effort as a stepped slider, with Ultracode as its own chip. `inline` lays the two out as order
 * slots of the footer row (slider first, Ultracode last) so Fast can sit between them.
 */
export function NativeChatEffortControl({
  descriptor,
  gone,
  busy,
  inline,
  reason,
  part,
  onSet
}: {
  descriptor: SessionOptionDescriptor
  gone: boolean
  busy: boolean
  inline: boolean
  reason: string | null
  /** Inline renders each part in its own slot, so focus order follows the footer left to right. */
  part?: 'slider' | 'ultracode'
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
  const level = ultracodeOn ? effortLevelUnderUltracode(stops, remembered) : current
  // A current value outside the stops (set by Arguments) is announced by name, not as a level.
  const unsetChoice = ultracodeOn
    ? undefined
    : choices.find((choice) => choice.value === current && !stops.includes(choice))
  const slider = (
    <NativeChatSessionOptionWriteGroup
      busy={busy}
      className={cn('flex min-w-0 flex-1', inline && 'order-1 mr-1')}
    >
      <NativeChatEffortSlider
        stops={
          gone
            ? []
            : stops.map((choice) => ({
                value: choice.value,
                label: nativeChatSessionChoiceShortLabel(choice, say, descriptor.id)
              }))
        }
        value={level}
        onValueChange={onSet}
        ariaLabel={nativeChatSessionOptionLabel(descriptor, say)}
        emptyReason={reason ?? noEffortReason()}
        unsetLabel={
          unsetChoice
            ? nativeChatSessionChoiceLabel(unsetChoice, say, descriptor.id)
            : stops.length && !gone
              ? say('notSet')
              : undefined
        }
        disabled={off}
        dimmed={ultracodeOn}
        busy={busy}
      />
    </NativeChatSessionOptionWriteGroup>
  )
  const ultracodeSlot = ultracode ? (
    <NativeChatSessionOptionWriteGroup busy={busy} className={cn(inline && 'order-3')}>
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
  ) : inline ? (
    <NativeChatEffortChipPlaceholder kind="ultracode" className="order-3" />
  ) : null
  if (part) {
    return part === 'slider' ? slider : ultracodeSlot
  }
  return (
    <>
      {slider}
      {ultracodeSlot}
    </>
  )
}
