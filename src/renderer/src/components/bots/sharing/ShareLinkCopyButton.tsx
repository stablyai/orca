// A share link's copy action: the copy icon alone (a check once copied), named by its tooltip.
import { Check, Copy } from 'lucide-react'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { copyLinkText } from '@/lib/clipboard/copy-link-text'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

export function ShareLinkCopyButton({
  url,
  copied = false
}: {
  url: string
  copied?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { copyText, status } = useClipboardTextCopyFeedback(url, { writeText: copyLinkText })
  const showCheck = status === 'copied' || (copied && status === 'idle')
  const label = showCheck ? t('bots.share.copied', 'Copied') : t('bots.share.copyLink', 'Copy link')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          onClick={() => void copyText()}
        >
          {showCheck ? <Check /> : <Copy />}
        </Button>
      </TooltipTrigger>
      <span role="status" className="sr-only">
        {status === 'copied' && label}
      </span>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  )
}
