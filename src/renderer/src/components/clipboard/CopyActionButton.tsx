import { useState } from 'react'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

type Props = Pick<
  React.ComponentProps<typeof Button>,
  'variant' | 'size' | 'disabled' | 'aria-label'
> & {
  children: string
  copy: () => Promise<boolean>
}

/** For host-managed copies. The action owns the clipboard contents, errors and safety warnings. */
export function CopyActionButton({ copy, children, disabled, ...props }: Props): React.JSX.Element {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  const { announce, clear, message, statusRegion } = useStatusAnnouncement(1500)

  const copiedLabel = t('auto.components.editor.CheckRunCopyButton.copied', 'Copied')
  const checkClassName =
    props.variant === 'ghost' || props.variant === 'ghost-muted'
      ? 'size-3.5 text-status-success'
      : 'size-3.5'

  const handleCopy = async (): Promise<void> => {
    clear()
    setPending(true)
    const copied = await copy().finally(() => setPending(false))
    if (copied) {
      announce(copiedLabel)
    }
  }

  return (
    <>
      <Button
        type="button"
        {...props}
        disabled={disabled || pending}
        onClick={() => void handleCopy()}
      >
        <span className="inline-grid items-center justify-items-center">
          <span
            aria-hidden={Boolean(message) || undefined}
            className={cn('col-start-1 row-start-1', message && 'invisible')}
          >
            {children}
          </span>
          <span
            aria-hidden={!message || undefined}
            className={cn(
              'col-start-1 row-start-1 inline-flex items-center gap-1.5',
              !message && 'invisible'
            )}
          >
            <Check className={checkClassName} />
            <span>{message ?? copiedLabel}</span>
          </span>
        </span>
      </Button>
      {statusRegion}
    </>
  )
}
