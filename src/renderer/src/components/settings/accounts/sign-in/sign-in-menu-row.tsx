import { useState } from 'react'
import { toast } from 'sonner'
import { copySignInLink } from './copy-sign-in-link'
import { Copy, Loader2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { DropdownMenuItem, useDropdownMenuClose } from '../../../ui/dropdown-menu'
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
  const closeMenu = useDropdownMenuClose()
  const [retryUrl, setRetryUrl] = useState<string | null>(null)
  const copy = async (link: string) => {
    setRetryUrl(null)
    if (await copySignInLink(link)) {
      closeMenu()
      toast.success(t('auto.components.OrcaSignInProgress.copied', 'Sign-in link copied'))
    } else {
      setRetryUrl(link)
    }
  }
  const copyLabel = t('accounts.antigravity.chatCopyLink', 'Copy sign-in link')
  const waiting = pending && !retryUrl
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
              disabled={waiting}
              onSelect={(event) => {
                event.preventDefault()
                if (pending && retryUrl) {
                  void copy(retryUrl)
                } else {
                  setRetryUrl(null)
                  onCopy(copy)
                }
              }}
            >
              {waiting ? <Loader2 className="motion-safe:animate-spin" /> : <Copy />}
            </DropdownMenuItem>
          </TooltipTrigger>
          <TooltipContent side="top">{copyLabel}</TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}
