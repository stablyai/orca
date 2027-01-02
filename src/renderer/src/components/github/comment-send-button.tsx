import { LoaderCircle, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/** Sits in the lower right corner of a comment field. */
export function CommentSendButton({
  label,
  sending,
  disabled,
  onSend
}: {
  label: string
  sending: boolean
  disabled: boolean
  onSend: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-sm"
          onClick={onSend}
          disabled={disabled}
          className="absolute bottom-3 right-3 shadow-sm"
          aria-label={label}
        >
          {sending ? <LoaderCircle className="size-4 animate-spin" /> : <Send className="size-4" />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
