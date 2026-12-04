import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useCustomBrowserActions } from './use-custom-browser-actions'

export function CustomBrowserMenu({
  url,
  nested = false,
  onClose
}: {
  url?: string
  nested?: boolean
  onClose?: () => void
}): React.JSX.Element | null {
  const actions = useCustomBrowserActions(url)
  const t = useTranslate()
  if (!actions.length) {
    return null
  }
  const label = t('browser.custom.openIn', 'Open in…')
  const items = actions.map((action) => (
    <DropdownMenuItem
      key={action.id}
      onSelect={() => {
        onClose?.()
        action.run()
      }}
    >
      {action.label}
    </DropdownMenuItem>
  ))
  return nested ? (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{label}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent>{items}</DropdownMenuSubContent>
    </DropdownMenuSub>
  ) : (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="w-full justify-start">
          {label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent data-custom-browser-menu>{items}</DropdownMenuContent>
    </DropdownMenu>
  )
}
