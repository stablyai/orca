import { useEffect, useRef, useState } from 'react'
import { AlertCircle } from 'lucide-react'
import { cn } from '@/lib/class-names'
import {
  uploadProgressPercent,
  type NativeChatStagedUploadState
} from '../drafts/native-chat-staged-uploads'

const RING_FADE_MS = 250
const MD_RADIUS = 10
const MD_CIRCUMFERENCE = 2 * Math.PI * MD_RADIUS
const SM_RADIUS = 5.5
const SM_CIRCUMFERENCE = 2 * Math.PI * SM_RADIUS

/** Thin clockwise upload progress ring that fades out smoothly at 100%. */
export function NativeChatUploadProgressRing({
  state,
  label,
  size = 'md',
  className
}: {
  state: NativeChatStagedUploadState | undefined
  label: string
  /** `md` is the 26px centered disc on thumbnails; `sm` fits inside a pill or card icon slot. */
  size?: 'md' | 'sm'
  className?: string
}): React.JSX.Element | null {
  const progress = uploadProgressPercent(state)
  const [fading, setFading] = useState(false)
  const prevStatusRef = useRef(state?.status)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const justCompleted = prevStatusRef.current === 'uploading' && state === undefined
  prevStatusRef.current = state?.status

  useEffect(() => {
    if (state !== undefined) {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      if (fading) {
        setFading(false)
      }
      return
    }
    if (justCompleted) {
      setFading(true)
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        setFading(false)
      }, RING_FADE_MS)
    }
  }, [state, justCompleted, fading])

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current)
      }
    },
    []
  )

  const showingDone = progress === undefined && (fading || justCompleted)
  if (progress === undefined && !showingDone) {
    return null
  }
  const value = showingDone ? 100 : progress!
  const isSm = size === 'sm'
  const viewBox = isSm ? '0 0 14 14' : '0 0 26 26'
  const center = isSm ? 7 : 13
  const radius = isSm ? SM_RADIUS : MD_RADIUS
  const circumference = isSm ? SM_CIRCUMFERENCE : MD_CIRCUMFERENCE
  const strokeWidth = isSm ? 1.75 : 2
  const offset = circumference * (1 - value / 100)

  return (
    <span
      role="progressbar"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn(
        'pointer-events-none flex items-center justify-center rounded-full transition-[opacity,transform] duration-250 ease-out',
        isSm ? 'size-3.5' : 'size-[26px] bg-background/85',
        showingDone ? 'scale-85 opacity-0' : 'scale-100 opacity-100',
        className
      )}
    >
      <svg viewBox={viewBox} className={cn('block -rotate-90', isSm ? 'size-3.5' : 'size-[26px]')}>
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          className="stroke-foreground/20"
        />
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          className="stroke-foreground transition-[stroke-dashoffset] duration-150 ease-linear"
        />
      </svg>
    </span>
  )
}

/** Centered alert disc shown on a dimmed thumbnail when its upload failed. */
export function NativeChatUploadFailedAlert({
  className
}: {
  className?: string
}): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={cn(
        'pointer-events-none flex size-[22px] items-center justify-center rounded-full bg-background/85 text-destructive',
        className
      )}
    >
      <AlertCircle className="size-3.5" />
    </span>
  )
}
