import { useState } from 'react'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { useTranslate } from '@/i18n/use-translate'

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

  const handleCopy = async (): Promise<void> => {
    clear()
    setPending(true)
    const copied = await copy().finally(() => setPending(false))
    if (copied) {
      announce(t('auto.components.editor.CheckRunCopyButton.copied', 'Copied'))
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
        {message ? (
          <Check
            className={
              props.variant === 'ghost' || props.variant === 'ghost-muted'
                ? 'size-3.5 text-status-success'
                : 'size-3.5'
            }
          />
        ) : null}
        {message ?? children}
      </Button>
      {statusRegion}
    </>
  )
}
