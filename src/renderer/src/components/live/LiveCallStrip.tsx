import { useEffect, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { LiveCallControlRow, LiveCallTranscript } from './LiveCallPanel'
import { noteLiveCallStripVisible, useLiveCall } from './live-call-store'

/** The running call at the top of its chat's message box. */
export function LiveCallStrip({ scopeKey }: { scopeKey: string }): React.JSX.Element | null {
  const t = useTranslate()
  const mine = useLiveCall((state) => state.phase !== 'idle' && state.scopeKey === scopeKey)
  const ref = useRef<HTMLDivElement>(null)
  // The floating pill stands in whenever this strip is off screen.
  useEffect(() => {
    const strip = ref.current
    if (!mine || !strip) {
      return
    }
    let visible = false
    const note = (next: boolean): void => {
      if (next !== visible) {
        visible = next
        noteLiveCallStripVisible(next)
      }
    }
    const observer = new IntersectionObserver((entries) =>
      note(entries.at(-1)?.isIntersecting === true)
    )
    observer.observe(strip)
    return () => {
      observer.disconnect()
      note(false)
    }
  }, [mine])
  if (!mine) {
    return null
  }
  return (
    <div
      ref={ref}
      role="group"
      aria-label={t('components.live-call.label', 'Call')}
      data-live-call-strip=""
      className="mb-1.5 min-w-0 rounded-lg bg-muted/70 py-1 pr-1 pl-1.5 text-xs text-muted-foreground"
    >
      <LiveCallControlRow />
      <LiveCallTranscript />
    </div>
  )
}
