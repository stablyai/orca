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
  onOpenChange,
  children
}: {
  provider: string
  disabledReason?: string
  pending?: boolean
  onOpenChange?: (open: boolean) => void
  children: ReactNode
}) {
  const t = useTranslate()
  const label = t('accounts.directory.addProvider', 'Add {{provider}} account', { provider })
  const button = (
    <Button
      size="icon-sm"
      variant="ghost-muted-inset"
      aria-label={label}
      aria-disabled={disabledReason ? true : undefined}
    >
      {pending ? <Loader2 className="motion-safe:animate-spin" /> : <Plus />}
    </Button>
  )
  const trigger = (
    <Tooltip>
      <TooltipTrigger asChild>
        {disabledReason ? button : <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>}
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {disabledReason ?? label}
      </TooltipContent>
    </Tooltip>
  )
  if (disabledReason) {
    return trigger
  }
  return (
    <DropdownMenu modal={false} onOpenChange={onOpenChange}>
      {trigger}
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          // Keep focus in the sign-in form if its code input already took focus.
          if (document.activeElement instanceof HTMLInputElement) {
            event.preventDefault()
          }
        }}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
