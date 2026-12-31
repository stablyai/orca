import * as React from 'react'
import * as SliderPrimitive from 'radix-ui/slider'

import { cn } from '@/lib/class-names'

type SliderProps = React.ComponentProps<typeof SliderPrimitive.Root> & {
  hideThumb?: boolean
  thumbLabels?: readonly string[]
  thumbValueLabels?: readonly string[]
  /** Dots the track at this many evenly spaced stops. */
  stops?: number
}

const THUMB_PX = 16

function Slider({
  className,
  value,
  defaultValue,
  hideThumb,
  thumbLabels,
  thumbValueLabels,
  stops = 0,
  ...props
}: SliderProps): React.ReactElement {
  const filled = value?.[0] ?? defaultValue?.[0] ?? 0
  const { min = 0, max = 100 } = props
  const thumbCount = Math.max((value ?? defaultValue)?.length ?? 1, 1)

  return (
    <SliderPrimitive.Root
      data-slot="slider"
      className={cn(
        'relative flex w-full touch-none select-none items-center',
        'data-[disabled]:opacity-50',
        className
      )}
      value={value}
      defaultValue={defaultValue}
      {...props}
    >
      <SliderPrimitive.Track
        data-slot="slider-track"
        className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-primary/20"
      >
        <SliderPrimitive.Range data-slot="slider-range" className="absolute h-full bg-primary" />
      </SliderPrimitive.Track>
      {Array.from({ length: stops }, (_, index) => {
        const fraction = stops > 1 ? index / (stops - 1) : 0
        return (
          <span
            key={index}
            aria-hidden
            data-slot="slider-stop"
            data-on={min + fraction * (max - min) <= filled || undefined}
            className="pointer-events-none absolute top-1/2 size-1 -translate-1/2 rounded-full bg-primary/45 data-[on]:bg-primary-foreground/70"
            // Under the thumb's centre, which stays inside the track at both ends.
            style={{ left: `calc(${THUMB_PX / 2}px + ${fraction} * (100% - ${THUMB_PX}px))` }}
          />
        )
      })}
      {Array.from({ length: thumbCount }, (_, index) => (
        <SliderPrimitive.Thumb
          key={index}
          data-slot="slider-thumb"
          aria-label={thumbLabels?.[index]}
          aria-valuetext={thumbValueLabels?.[index]}
          className={cn(
            'block size-4 rounded-full border border-primary/40 bg-background shadow-sm',
            'transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            'disabled:pointer-events-none disabled:opacity-50',
            hideThumb && 'opacity-0 focus-visible:opacity-100'
          )}
        />
      ))}
    </SliderPrimitive.Root>
  )
}

export { Slider }
