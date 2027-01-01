import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type WheelEventHandler
} from 'react'
import { cn } from '@/lib/class-names'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { HardwareButtonPhase } from '#shared/emulator/emulator-hardware-frame'
import type { DeviceFrameLayout } from './emulator-device-frame-layout'
import type { DeviceHardwareControl } from './emulator-device-profiles'
import { titaniumCapStyle } from './emulator-watch-case'

/** The edge a hit area reaches past a thin cap, so it stays easy to hit. */
const MIN_HIT_DEPTH_PX = 12

const CAP_SHAPE = {
  crown: 'rounded-md',
  left: 'rounded-l-md',
  right: 'rounded-r-md'
} as const

type CapTone = 'action' | 'titanium' | 'black'

const CAP_TONE: Record<CapTone, string> = {
  action: 'bg-emulator-watch-action',
  titanium: '',
  black: 'bg-black ring-1 ring-white/20 group-enabled:group-hover:ring-white/40'
}

type EmulatorHardwareControlsProps = {
  layout: DeviceFrameLayout
  disabled: boolean
  onPress: (control: DeviceHardwareControl, phase: HardwareButtonPhase) => void
  onCrownWheel: WheelEventHandler<HTMLButtonElement>
}

/** Clickable buttons on the device body; press and release go to the guest separately, so holds work. */
export function EmulatorHardwareControls({
  layout,
  disabled,
  onPress,
  onCrownWheel
}: EmulatorHardwareControlsProps) {
  return layout.profile.controls.map((control) => (
    <HardwareControl
      // A disabled button never gets its pointer-up, so disabling remounts it and the unmount releases the press.
      key={`${control.id}:${disabled ? 'off' : 'on'}`}
      control={control}
      layout={layout}
      disabled={disabled}
      onPress={onPress}
      onCrownWheel={onCrownWheel}
    />
  ))
}

type HardwareControlProps = Omit<EmulatorHardwareControlsProps, 'layout'> & {
  control: DeviceHardwareControl
  layout: DeviceFrameLayout
}

function HardwareControl({
  control,
  layout,
  disabled,
  onPress,
  onCrownWheel
}: HardwareControlProps) {
  const t = useTranslate()
  const [pressed, setPressed] = useState(false)
  // A control removed mid-press (the frame switched off, or disabled) would leave the guest's button held.
  const pressedRef = useRef(false)
  const releaseOnUnmountRef = useRef(() => onPress(control, 'up'))
  useEffect(() => {
    releaseOnUnmountRef.current = () => onPress(control, 'up')
  })
  useEffect(
    () => () => {
      if (pressedRef.current) {
        releaseOnUnmountRef.current()
      }
    },
    []
  )
  const label = hardwareControlLabel(control, t)
  const tone: CapTone = control.accent
    ? 'action'
    : layout.profile.finish === 'titanium'
      ? 'titanium'
      : 'black'
  const depth = Math.min(layout.hardwareOutset, Math.max(3, layout.screenShortSide * control.depth))
  // A press only sinks the part that stands proud, so the cap never drops below the crown guard.
  const guardDepth =
    control.edge === 'right' && layout.profile.guard
      ? Math.min(depth, layout.screenShortSide * layout.profile.guard.depth)
      : 0
  const pressedDepth = guardDepth + (depth - guardDepth) * 0.6
  // The hit area runs into the bezel, never past it onto the screen.
  const overlap = Math.min(layout.bezel * 0.6, MIN_HIT_DEPTH_PX)
  const hitWidth = overlap + Math.max(depth, Math.min(layout.hardwareOutset, MIN_HIT_DEPTH_PX))
  const height = layout.shellHeight * control.length
  const top = layout.shellHeight * control.center - height / 2
  const bodyEdge =
    control.edge === 'right' ? layout.hardwareOutset + layout.shellWidth : layout.hardwareOutset
  const left = control.edge === 'right' ? bodyEdge - overlap : bodyEdge + overlap - hitWidth

  // The ref, not state: pointerup and lostpointercapture can both arrive before a re-render.
  const release = (): void => {
    if (pressedRef.current) {
      pressedRef.current = false
      setPressed(false)
      onPress(control, 'up')
    }
  }
  const press = (): void => {
    if (!pressed && !disabled) {
      pressedRef.current = true
      setPressed(true)
      onPress(control, 'down')
    }
  }
  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0) {
      return
    }
    event.preventDefault()
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {}
    press()
  }
  // Assistive tech can activate a button with a bare click (detail 0) and no pointer or key events.
  const handleClick = (event: MouseEvent<HTMLButtonElement>): void => {
    if (event.detail === 0 && !pressed && !disabled) {
      onPress(control, 'press')
    }
  }
  const handleKey = (event: KeyboardEvent<HTMLButtonElement>, down: boolean): void => {
    if (event.key !== ' ' && event.key !== 'Enter') {
      return
    }
    event.preventDefault()
    if (down && !event.repeat) {
      press()
    } else if (!down) {
      release()
    }
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          disabled={disabled}
          className="group absolute z-10 cursor-pointer rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
          style={{
            left: `${left}px`,
            top: `${top}px`,
            width: `${hitWidth}px`,
            height: `${height}px`
          }}
          onClick={handleClick}
          onPointerDown={handlePointerDown}
          onPointerUp={release}
          onPointerCancel={release}
          onLostPointerCapture={release}
          onKeyDown={(event) => handleKey(event, true)}
          onKeyUp={(event) => handleKey(event, false)}
          onBlur={release}
          onWheel={control.rotates ? onCrownWheel : undefined}
          // A sideways swipe while turning the crown must not page the pane's history.
          data-orca-history-swipe-ignore={control.rotates && !disabled ? '' : undefined}
        >
          <span
            aria-hidden="true"
            className={cn(
              'absolute inset-y-0 transition-[width,filter] duration-75',
              CAP_SHAPE[control.rotates ? 'crown' : control.edge],
              CAP_TONE[tone],
              {
                'brightness-90': pressed,
                'group-enabled:group-hover:brightness-110': !pressed && tone !== 'black'
              }
            )}
            style={{
              ...(tone === 'titanium' ? titaniumCapStyle(Boolean(control.rotates)) : null),
              // Pressing pushes the cap into the body.
              width: `${pressed ? pressedDepth : depth}px`,
              [control.edge === 'right' ? 'left' : 'right']: `${overlap}px`
            }}
          />
        </button>
      </TooltipTrigger>
      <TooltipContent side={control.edge} sideOffset={4}>
        {control.rotates
          ? t('emulator.hardware.digitalCrownHint', 'Digital Crown: click to press, scroll to turn')
          : label}
      </TooltipContent>
    </Tooltip>
  )
}

function hardwareControlLabel(
  control: DeviceHardwareControl,
  t: ReturnType<typeof useTranslate>
): string {
  switch (control.id) {
    case 'digital-crown':
      return t('emulator.hardware.digitalCrown', 'Digital Crown')
    case 'side-button':
      return t('emulator.hardware.sideButton', 'Side button')
    case 'action-button':
      return t('emulator.hardware.actionButton', 'Action button')
  }
}
