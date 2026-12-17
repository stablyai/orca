import { Copy, EllipsisVertical } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent
} from '../../../ui/dropdown-menu'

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
  return (
    <div className="flex items-center gap-1">
      <DropdownMenuItem className="flex-1" {...props} onSelect={onSignIn}>
        {label}
      </DropdownMenuItem>
      {onCopy && !props.disabled && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger
            hideChevron
            className="size-8 justify-center"
            aria-label={t('accounts.rowMenu.moreActionsFor', 'More actions for {{label}}', {
              label
            })}
          >
            <EllipsisVertical />
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent sideOffset={10}>
            <DropdownMenuItem onSelect={onCopy}>
              <Copy />
              {t('accounts.antigravity.chatCopyLink', 'Copy sign-in link')}
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
    </div>
  )
}
