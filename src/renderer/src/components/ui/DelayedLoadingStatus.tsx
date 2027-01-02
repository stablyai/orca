import { useEffect, useImperativeHandle, useState } from 'react'
import { cn } from '@/lib/class-names'
import { LoadingSpinner } from './LoadingSpinner'
import { TextSweep } from './text-sweep'

export function DelayedLoadingStatus({
  label,
  delayMs = 200,
  showNowRef,
  sweep = false,
  className
}: {
  label: string
  delayMs?: number
  showNowRef?: React.Ref<() => void>
  /** Sweep a highlight over the words instead of showing a spinner. */
  sweep?: boolean
  className?: string
}): React.JSX.Element {
  const [visible, setVisible] = useState(false)
  useImperativeHandle(showNowRef, () => () => setVisible(true), [])
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), delayMs)
    return () => clearTimeout(timer)
  }, [delayMs])

  // Assistive technology needs the live region to exist before its text changes.
  return (
    <div
      role="status"
      className={cn('flex shrink-0 items-center gap-2 text-xs text-muted-foreground', className)}
    >
      {visible &&
        (sweep ? (
          <TextSweep text={label} />
        ) : (
          <>
            <LoadingSpinner className="size-4" />
            <span>{label}</span>
          </>
        ))}
    </div>
  )
}
