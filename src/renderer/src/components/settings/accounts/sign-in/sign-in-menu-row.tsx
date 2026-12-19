import { useState } from 'react'
import { useCopyFeedbackState } from '@/components/right-sidebar/source-control/notes/copy-feedback'
import { copySignInLink } from './copy-sign-in-link'
import { Check, Copy, Loader2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { DropdownMenuItem } from '../../../ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'

type ReceiveLink = (url: string) => void

/** Expanding a provider can move the trigger or focus a form underneath the open menu. */
export function useSignInMenuCopy(
  pending: boolean,
  start: (receive?: ReceiveLink) => void,
  reveal: () => void
) {
  const [requested, setRequested] = useState(false)
  return {
    pending,
    copying: requested && pending,
    onSignIn() {
      setRequested(false)
      reveal()
      start()
    },
    onOpenChange(open: boolean) {
      if (!open) {
        setRequested(false)
        if (requested && pending) {
          reveal()
        }
      }
    },
    onCopy(receive: ReceiveLink) {
      setRequested(true)
      start(receive)
    }
  }
}

export function SignInMenuRow({
  label,
  onSignIn,
  onCopy,
  pending = false,
  ...props
}: {
  label: string
  onSignIn: () => void
  onCopy?: (receive: ReceiveLink) => void
  pending?: boolean
  disabled?: boolean
  'aria-label'?: string
}) {
  const t = useTranslate()
  const [url, setUrl] = useState<string | null>(null)
  const [copied, showCopied] = useCopyFeedbackState(false)
  const copy = async (link: string) => {
    setUrl(link)
    showCopied(await copySignInLink(link))
  }
  const copyLabel = copied
    ? t('accounts.hostSignIn.copied', 'Copied')
    : t('accounts.antigravity.chatCopyLink', 'Copy sign-in link')
  return (
    <div className="flex items-center gap-1">
      <DropdownMenuItem
        className="flex-1"
        {...props}
        disabled={props.disabled || pending}
        onSelect={onSignIn}
      >
        {label}
      </DropdownMenuItem>
      {onCopy && !props.disabled && (
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuItem
              className="size-8 justify-center"
              aria-label={copyLabel}
              textValue={copyLabel}
              disabled={pending && !url}
              onSelect={(event) => {
                event.preventDefault()
                if (pending) {
                  if (url) {
                    void copy(url)
                  }
                } else {
                  setUrl(null)
                  onCopy(copy)
                }
              }}
            >
              {copied ? (
                <Check className="text-status-success" strokeWidth={2.5} />
              ) : pending && !url ? (
                <Loader2 className="motion-safe:animate-spin" />
              ) : (
                <Copy />
              )}
            </DropdownMenuItem>
          </TooltipTrigger>
          <TooltipContent side="top">{copyLabel}</TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}
