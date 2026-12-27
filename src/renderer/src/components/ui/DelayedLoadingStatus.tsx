import { useEffect, useImperativeHandle, useState } from 'react'
import { cn } from '@/lib/class-names'
import { LoadingSpinner } from './LoadingSpinner'

export function DelayedLoadingStatus({
  label,
  delayMs = 200,
  showNowRef,
  className
}: {
  label: string
  delayMs?: number
  showNowRef?: React.Ref<() => void>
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
      {visible && (
        <>
          <LoadingSpinner className="size-4" />
          <span>{label}</span>
        </>
      )}
    </div>
  )
}
