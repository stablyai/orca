import { Copy } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { DropdownMenuItem } from '../../../ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'

export function SignInMenuRow({
  label,
  onSignIn,
  onCopy,
  ...props
}: {
  label: string
  onSignIn: () => void
  onCopy?: () => void
  disabled?: boolean
  'aria-label'?: string
}) {
  const t = useTranslate()
  const copyLabel = t('accounts.antigravity.chatCopyLink', 'Copy sign-in link')
  return (
    <div className="flex items-center gap-1">
      <DropdownMenuItem className="flex-1" {...props} onSelect={onSignIn}>
        {label}
      </DropdownMenuItem>
      {onCopy && !props.disabled && (
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuItem
              className="size-8 justify-center"
              aria-label={copyLabel}
              textValue={copyLabel}
              onSelect={onCopy}
            >
              <Copy />
            </DropdownMenuItem>
          </TooltipTrigger>
          <TooltipContent side="top">{copyLabel}</TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}
