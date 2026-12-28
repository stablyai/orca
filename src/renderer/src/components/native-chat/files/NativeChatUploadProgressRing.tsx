import { useEffect, useState } from 'react'
import { AlertCircle } from 'lucide-react'
import { SpinnerFrame } from '@/components/ui/LoadingSpinner'
import { cn } from '@/lib/class-names'
import {
  uploadProgressPercent,
  type NativeChatStagedUploadState
} from '@/store/native-chat/drafts/native-chat-staged-uploads'

const THUMBNAIL_DISC = 'size-[26px] rounded-full bg-background/85'
const RING_FADE_MS = 250
const MD_RADIUS = 10
const MD_CIRCUMFERENCE = 2 * Math.PI * MD_RADIUS
const PENDING_ARC_OFFSET = MD_CIRCUMFERENCE * 0.72
const SM_RADIUS = 5.5
const SM_CIRCUMFERENCE = 2 * Math.PI * SM_RADIUS

function UploadRingSvg({
  viewBox,
  center,
  radius,
  strokeWidth,
  circumference,
  offset,
  svgClassName,
  arcClassName
}: {
  viewBox: string
  center: number
  radius: number
  strokeWidth: number
  circumference: number
  offset: number
  svgClassName: string
  arcClassName: string
}): React.JSX.Element {
  return (
    <svg viewBox={viewBox} className={svgClassName}>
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
        className={arcClassName}
      />
    </svg>
  )
}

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
  const status = state?.status
  const [prevStatus, setPrevStatus] = useState(status)
  const [fading, setFading] = useState(false)

  if (prevStatus !== status) {
    setPrevStatus(status)
    setFading(prevStatus === 'uploading' && status === undefined)
  }

  useEffect(() => {
    if (!fading) {
      return
    }
    const timer = setTimeout(() => setFading(false), RING_FADE_MS)
    return () => clearTimeout(timer)
  }, [fading])

  const showingDone = progress === undefined && fading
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
        'pointer-events-none flex items-center justify-center transition-[opacity,transform] duration-250 ease-out',
        isSm ? 'size-3.5 rounded-full' : THUMBNAIL_DISC,
        showingDone ? 'scale-85 opacity-0' : 'scale-100 opacity-100',
        className
      )}
    >
      <UploadRingSvg
        viewBox={viewBox}
        center={center}
        radius={radius}
        strokeWidth={strokeWidth}
        circumference={circumference}
        offset={offset}
        svgClassName={cn('block -rotate-90', isSm ? 'size-3.5' : 'size-[26px]')}
        arcClassName="stroke-foreground transition-[stroke-dashoffset] duration-150 ease-linear"
      />
    </span>
  )
}

/** Centered disc on a dimmed thumbnail while it is still being saved, before any upload progress. */
export function NativeChatUploadPendingDisc({
  className
}: {
  className?: string
}): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={cn(
        'pointer-events-none flex items-center justify-center',
        THUMBNAIL_DISC,
        className
      )}
    >
      <SpinnerFrame className="size-[26px]">
        <UploadRingSvg
          viewBox="0 0 26 26"
          center={13}
          radius={MD_RADIUS}
          strokeWidth={2}
          circumference={MD_CIRCUMFERENCE}
          offset={PENDING_ARC_OFFSET}
          svgClassName="block size-[26px]"
          arcClassName="stroke-foreground"
        />
      </SpinnerFrame>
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
        'pointer-events-none flex items-center justify-center text-destructive',
        THUMBNAIL_DISC,
        className
      )}
    >
      <AlertCircle className="size-3.5" />
    </span>
  )
}
