import { ChevronsLeftRight, ChevronsRightLeft } from 'lucide-react'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { toggleTabCollapsed, useIsTabCollapsed } from '../strip/collapsed-tabs'

export function CollapseTabMenuItem({ unifiedTabId }: { unifiedTabId: string }): React.JSX.Element {
  const t = useTranslate()
  const collapsed = useIsTabCollapsed(unifiedTabId)
  const Icon = collapsed ? ChevronsLeftRight : ChevronsRightLeft
  return (
    <ContextMenuItem onSelect={() => toggleTabCollapsed(unifiedTabId)}>
      <Icon className="size-3.5 shrink-0" />
      {collapsed
        ? t('components.tab.bar.CollapseTabMenuItem.expand', 'Expand Tab')
        : t('components.tab.bar.CollapseTabMenuItem.collapse', 'Collapse to Icon')}
    </ContextMenuItem>
  )
}
