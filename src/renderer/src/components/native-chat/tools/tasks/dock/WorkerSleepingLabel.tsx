import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

type Translate = ReturnType<typeof useTranslate>

/** What a sleeping worker's line says, for screen readers and labels: its last state, then Sleeping. */
export function workerSleepingText(t: Translate, prior: string): string {
  const sleeping = t('components.native-chat.workerDock.sleeping', 'Sleeping')
  return prior ? `${prior} · ${sleeping}` : sleeping
}

/** A worker whose agent Orca stopped for inactivity: its last state, muted, then "Sleeping". The last
 *  state gives way first at narrow widths; "Sleeping" always shows whole. With no last state (or a
 *  plain Idle, which sleeping already says) it reads "Sleeping" alone. */
export function WorkerSleepingLabel({
  prior,
  className
}: {
  prior: string
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const sleeping = t('components.native-chat.workerDock.sleeping', 'Sleeping')
  const hint = t(
    'components.native-chat.workerDock.sleepingHint',
    'Paused after inactivity. Wakes when messaged or given a task.'
  )
  return (
    <span data-worker-sleeping="" className={cn('flex min-w-0 whitespace-pre', className)}>
      {prior ? <span className="min-w-0 truncate">{prior}</span> : null}
      <span className="shrink-0" title={hint}>
        {prior ? ` · ${sleeping}` : sleeping}
      </span>
    </span>
  )
}
