import { Check, Copy } from 'lucide-react'
import {
  useClipboardTextCopyFeedback,
  type ClipboardCopyOptions
} from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

type CopyTextButtonProps = ClipboardCopyOptions &
  Pick<
    React.ComponentProps<typeof Button>,
    'variant' | 'size' | 'className' | 'title' | 'aria-label'
  > & {
    text: string
    label: string
    showLabel?: boolean
    onCopied?: () => void
  }

export function CopyTextButton({
  text,
  label,
  showLabel = false,
  onCopied,
  writeText,
  onCopyError,
  variant = showLabel ? 'ghost' : 'ghost-muted',
  size = showLabel ? 'xs' : 'icon-xs',
  className,
  ...props
}: CopyTextButtonProps): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const { canCopy, copyText, status, feedbackId } = useClipboardTextCopyFeedback(text, {
    writeText,
    onCopyError
  })
  const accessibleLabel =
    status === 'copied'
      ? t('auto.components.editor.CheckRunCopyButton.copied', 'Copied')
      : status === 'failed'
        ? t('auto.components.editor.CheckRunCopyButton.failed', "Couldn't copy")
        : canCopy
          ? label
          : t('auto.components.editor.CheckRunCopyButton.empty', 'Nothing to copy')

  const button = (
    <Button
      type="button"
      variant={variant}
      size={size}
      aria-label={showLabel ? undefined : accessibleLabel}
      {...props}
      disabled={!canCopy}
      onClick={() => {
        void copyText().then((copied) => {
          if (copied && mountedRef.current) {
            onCopied?.()
          }
        })
      }}
      className={className}
    >
      {status === 'copied' ? (
        <Check className={showLabel ? undefined : 'text-status-success'} />
      ) : (
        <Copy className={status === 'failed' ? 'text-destructive' : undefined} />
      )}
      {showLabel && label}
    </Button>
  )

  return (
    <>
      {showLabel ? (
        button
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {accessibleLabel}
          </TooltipContent>
        </Tooltip>
      )}
      <span role="status" className="sr-only">
        {(status === 'copied' || (status === 'failed' && !onCopyError && !writeText)) && (
          <span key={feedbackId}>{accessibleLabel}</span>
        )}
      </span>
    </>
  )
}
