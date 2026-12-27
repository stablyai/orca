import { useId } from 'react'
import { ChevronRight } from 'lucide-react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { ephemeralVmErrorText } from '@/runtime/ephemeral-vm/ephemeral-vm-error-copy'
import { ERROR_TOAST_DURATION } from '@/store/repos/repo-state'
import type { EphemeralVmFailure } from '../../../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'

/** Coded failures read as plain sentences; anything else is raw text, folded behind Show details. */
export function showVmWakeFailure(failure: EphemeralVmFailure): void {
  const title = translate(
    'auto.lib.sidebarWorktreeActivation.wakeEphemeralVmFailed',
    "Couldn't wake the VM"
  )
  if (failure.errorCode || !failure.error) {
    toast.error(title, {
      description: ephemeralVmErrorText(failure) || undefined,
      duration: ERROR_TOAST_DURATION
    })
    return
  }
  // Why re-shown on toggle: sonner measures a toast only when its content props change.
  const show = (open: boolean, id?: string | number): void => {
    const toastId = toast.error(title, {
      id,
      description: (
        <VmWakeErrorDetails
          detail={failure.error}
          open={open}
          onOpenChange={(next) => show(next, toastId)}
        />
      ),
      duration: open ? Number.POSITIVE_INFINITY : ERROR_TOAST_DURATION
    })
  }
  show(false)
}

function VmWakeErrorDetails({
  detail,
  open,
  onOpenChange
}: {
  detail: string
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const detailId = useId()
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? detailId : undefined}
        onClick={() => onOpenChange(!open)}
        className="flex h-5 w-fit items-center gap-1.5 rounded-sm leading-5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        {open
          ? t('auto.components.UpdateCard.5194358929', 'Hide details')
          : t('auto.components.UpdateCard.8bc9e17d8f', 'Show details')}
        <ChevronRight
          aria-hidden
          className={`size-3.5 transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
        />
      </button>
      {/* aria-live off: the toaster is a live region and would read the whole error aloud. */}
      {open ? (
        <div
          id={detailId}
          role="region"
          aria-label={t('auto.components.UpdateCard.3553a8672f', 'Details')}
          aria-live="off"
          tabIndex={0}
          className="scrollbar-sleek mt-2 max-h-[min(11rem,100vh-9rem)] overflow-y-auto rounded-md bg-muted/60 px-3 py-2 font-mono text-xs leading-[18px] whitespace-pre-wrap outline-none select-text focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {detail}
        </div>
      ) : null}
    </>
  )
}
