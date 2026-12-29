import { OctagonXIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { translate } from '@/i18n/i18n'
import { TextAroundName } from '@/store/slices/worktrees/create/local-base-ref-not-updated-card'
import { worktreeCreateTimeoutReason, type WorktreeCreateTimeout } from './worktree-create-timeout'

export type WorktreeCreateTimeoutAction = {
  label: string
  onClick: (dismiss: () => void) => void
}

/** Stays until it is closed, acted on, or dismissed through the returned function. */
export function showWorktreeCreateTimeoutToast({
  name,
  timeout,
  action,
  onClosed
}: {
  name: string
  timeout: WorktreeCreateTimeout
  action?: WorktreeCreateTimeoutAction
  onClosed?: () => void
}): () => void {
  const title = (value: string): string =>
    translate('components.workspace.creation.timeout.title', 'Couldn’t create {{name}}', {
      name: value
    })
  const id = toast.custom(
    (toastId) => {
      const dismiss = (): void => void toast.dismiss(toastId)
      return (
        <div
          data-toast-card
          className="relative flex w-full gap-2 rounded-[var(--radius)] border border-[var(--notice-border)] bg-[var(--notice-surface)] p-3 text-[13px] leading-5 text-popover-foreground shadow-notice"
        >
          <NoticeCloseButton
            label={translate('auto.components.ui.sonner.closeToast', 'Close toast')}
            onClick={dismiss}
          />
          <OctagonXIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="flex min-w-0 font-medium" title={title(name)}>
              <TextAroundName format={title} name={name} />
            </p>
            <p className="mt-0.5 text-popover-foreground/80 [overflow-wrap:anywhere]">
              {worktreeCreateTimeoutReason(timeout)}
            </p>
            {action ? (
              <Button
                type="button"
                variant="secondary"
                size="xs-notice"
                className="mt-2.5"
                onClick={() => action.onClick(dismiss)}
              >
                {action.label}
              </Button>
            ) : null}
          </div>
        </div>
      )
    },
    {
      className: 'w-[var(--width)]',
      duration: Infinity,
      closeButton: false,
      onDismiss: onClosed,
      onAutoClose: onClosed
    }
  )
  return () => void toast.dismiss(id)
}
