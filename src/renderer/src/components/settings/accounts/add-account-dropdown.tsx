import { useContext, type ReactNode } from 'react'
import { Loader2, Plus } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../../ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { AddAccountRow } from './account-provider'

export function AddAccountDropdown({
  disabledReason,
  pending,
  onOpenChange,
  children
}: {
  disabledReason?: string
  pending?: boolean
  onOpenChange?: (open: boolean) => void
  children: ReactNode
}) {
  const t = useTranslate()
  const row = useContext(AddAccountRow)
  const button = (
    <Button
      size={row ? 'sm' : 'xs'}
      variant="ghost-muted"
      className={row ? '-ml-8 w-full justify-start' : '-mr-2 ml-auto'}
      aria-disabled={disabledReason ? true : undefined}
    >
      {pending ? <Loader2 className="motion-safe:animate-spin" /> : <Plus />}
      {t('accounts.directory.addAccount', 'Add account')}
      {row && (
        <span className="truncate font-normal text-muted-foreground">
          {t('accounts.directory.addAccountHint', 'Switch between multiple accounts')}
        </span>
      )}
    </Button>
  )
  if (disabledReason) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {disabledReason}
        </TooltipContent>
      </Tooltip>
    )
  }
  return (
    <DropdownMenu modal={false} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      <DropdownMenuContent align={row ? 'start' : 'end'}>{children}</DropdownMenuContent>
    </DropdownMenu>
  )
}
