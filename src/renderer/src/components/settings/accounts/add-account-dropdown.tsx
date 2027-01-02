import type { ReactNode } from 'react'
import { Loader2, Plus } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../../ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'

export function AddAccountDropdown({
  provider,
  disabledReason,
  pending,
  onAdd,
  onOpenChange,
  children
}: {
  provider: string
  disabledReason?: string
  pending?: boolean
  /** Adds right away, with no menu. */
  onAdd?: () => void
  onOpenChange?: (open: boolean) => void
  children?: ReactNode
}) {
  const t = useTranslate()
  const label = t('accounts.directory.addProvider', 'Add {{provider}} account', { provider })
  const opensMenu = !disabledReason && !onAdd
  const button = (
    <Button
      size="icon-sm"
      variant="ghost-muted-inset"
      aria-label={label}
      aria-disabled={disabledReason ? true : undefined}
      {...(onAdd && !disabledReason ? { onClick: onAdd } : {})}
    >
      {pending ? <Loader2 className="motion-safe:animate-spin" /> : <Plus />}
    </Button>
  )
  const trigger = (
    <Tooltip>
      <TooltipTrigger asChild>
        {opensMenu ? <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger> : button}
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {disabledReason ?? label}
      </TooltipContent>
    </Tooltip>
  )
  if (!opensMenu) {
    return trigger
  }
  return (
    <DropdownMenu modal={false} onOpenChange={onOpenChange}>
      {trigger}
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  )
}
