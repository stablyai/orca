import { ArrowUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { focusOpenStartPage } from '@/lib/workspace/creation/start-page-field-focus'
import type { StartPageHostUpdate } from '@/lib/workspace/creation/start-page-host-update'

/** Held back until its warning was read, so it is not one press away. */
export function hostUpdateNeedsConfirming({ need, entry }: StartPageHostUpdate): boolean {
  return (
    entry?.phase === 'available' &&
    (entry.error !== null ||
      entry.updateAnyway !== undefined ||
      // Only what blocks Send says this beside its button.
      (need !== 'start' && entry.liveLeafCount > 0))
  )
}

/** Whether Send gives way to the update, as nothing can start before it. */
export function hostUpdateTakesSend(update: StartPageHostUpdate): boolean {
  const { need, entry, running, checking } = update
  return (
    need === 'start' &&
    !running &&
    !checking &&
    (entry?.phase === 'failed' ||
      (entry?.phase === 'available' && !hostUpdateNeedsConfirming(update)))
  )
}

/** Send's place while the host has to be updated first: the press, then its progress. */
export function StartPageHostUpdateButton({
  update,
  waits,
  hasTask,
  onUpdate
}: {
  /** Null once the host is back and the form is getting ready to send. */
  update: StartPageHostUpdate | null
  waits: boolean
  hasTask: boolean
  onUpdate: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const press = (
    <>
      {hasTask
        ? t('startPage.hostUpdate.updateAndSend', 'Update & send')
        : t('startPage.hostUpdate.updateAndStart', 'Update & start')}
      <ArrowUp className="size-4" />
    </>
  )
  const entry = update?.entry
  const progress = entry?.phase === 'downloading' ? entry.progress : null
  const isBack = waits && update?.running !== true
  const label = !waits
    ? entry?.phase === 'failed' && !entry.managedCheckFailed
      ? t('startPage.hostUpdate.retry', 'Retry update')
      : press
    : isBack
      ? t('startPage.hostUpdate.gettingReady', 'Getting ready')
      : entry?.phase === 'restarting'
        ? t('startPage.hostUpdate.restarting', 'Restarting')
        : progress === null
          ? t('startPage.hostUpdate.updating', 'Updating')
          : t('startPage.hostUpdate.updatingProgress', 'Updating {{percent}}%', {
              percent: Math.round(progress)
            })
  const filled = isBack || entry?.phase === 'restarting' ? 1 : (progress ?? 0) / 100
  return (
    <Button
      type="button"
      variant="composer-primary"
      size="round-label"
      disabled={waits}
      className={waits ? 'relative overflow-hidden' : undefined}
      // As Send does, so the task keeps the cursor.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        // From the keyboard, the button it had disables.
        focusOpenStartPage()
        onUpdate()
      }}
    >
      {waits ? (
        <span
          aria-hidden="true"
          className="absolute inset-0 origin-left bg-foreground/12 transition-transform duration-300 ease-linear motion-reduce:transition-none"
          style={{ transform: `scaleX(${filled})` }}
        />
      ) : null}
      {/* As wide as the press it was, so what is beside it stays put while it works. */}
      <span
        className={cn(
          'relative grid justify-items-center tabular-nums *:[grid-area:1/1]',
          waits && 'text-foreground'
        )}
      >
        <span aria-hidden="true" className="invisible flex items-center gap-1.5">
          {press}
        </span>
        <span className="flex items-center gap-1.5">{label}</span>
      </span>
    </Button>
  )
}
