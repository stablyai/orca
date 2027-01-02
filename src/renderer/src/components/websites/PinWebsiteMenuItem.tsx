import { Plus } from 'lucide-react'
import { canPinWebsites } from '@/components/plugins/pages/plugin-pages'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { openWebsiteDialog } from './pinned-website-store'

/** "Pin website…" in the rail's and the icon row's "…" menus. */
export function PinWebsiteMenuItem(): React.JSX.Element | null {
  const t = useTranslate()
  return canPinWebsites() ? (
    <DropdownMenuItem onSelect={() => openWebsiteDialog({ kind: 'pin' })}>
      <Plus className="size-3.5" aria-hidden />
      {t('websites.pinAction', 'Pin website…')}
    </DropdownMenuItem>
  ) : null
}
