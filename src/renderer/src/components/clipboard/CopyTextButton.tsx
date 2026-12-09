import React from 'react'
import { Check, Copy } from 'lucide-react'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export function CopyTextButton({
  text,
  label,
  variant = 'ghost',
  size = 'icon-xs'
}: {
  text: string
  label: string
  variant?: React.ComponentProps<typeof Button>['variant']
  size?: React.ComponentProps<typeof Button>['size']
}): React.JSX.Element {
  const t = useTranslate()
  const { canCopy, copyText, status } = useClipboardTextCopyFeedback(text)
  const accessibleLabel =
    status === 'copied'
      ? t('auto.components.editor.CheckRunCopyButton.copied', 'Copied')
      : status === 'failed'
        ? t('auto.components.editor.CheckRunCopyButton.failed', "Couldn't copy")
        : canCopy
          ? label
          : t('auto.components.editor.CheckRunCopyButton.empty', 'Nothing to copy')

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={variant}
          size={size}
          aria-label={accessibleLabel}
          disabled={!canCopy}
          onClick={() => void copyText()}
          className={cn(
            'text-muted-foreground',
            status === 'copied' && 'text-status-success',
            status === 'failed' && 'text-destructive'
          )}
        >
          {status === 'copied' ? <Check /> : <Copy />}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {accessibleLabel}
      </TooltipContent>
    </Tooltip>
  )
}
