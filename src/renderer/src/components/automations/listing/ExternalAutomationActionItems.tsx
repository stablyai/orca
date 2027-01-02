import { Pause, Play, Trash2 } from 'lucide-react'
import type { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import type { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { ExternalAutomationAction } from '#shared/automations/external/external-automation'

/** Run, pause or resume, and delete: the same in the row's ⋯ menu and its right-click menu. */
export function ExternalAutomationActionItems({
  Item,
  Separator,
  enabled,
  disabledMessage,
  onAction
}: {
  Item: typeof DropdownMenuItem | typeof ContextMenuItem
  Separator: typeof DropdownMenuSeparator | typeof ContextMenuSeparator
  enabled: boolean
  /** Why no action is possible now; null when they are. */
  disabledMessage: string | null
  onAction: (action: ExternalAutomationAction) => void
}): React.JSX.Element {
  const t = useTranslate()
  const actionDisabled = disabledMessage !== null
  return (
    <>
      <Item disabled={actionDisabled} onSelect={() => onAction('run')}>
        <Play className="size-3.5" />
        <span className="min-w-0 truncate">
          {disabledMessage ??
            t('auto.components.automations.AutomationsPage.2faecab10b', 'Run Now')}
        </span>
      </Item>
      <Item disabled={actionDisabled} onSelect={() => onAction(enabled ? 'pause' : 'resume')}>
        {enabled ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
        {enabled
          ? t('auto.components.automations.AutomationsPage.b457436d6a', 'Pause')
          : t('auto.components.automations.AutomationsPage.376631ef2b', 'Resume')}
      </Item>
      <Separator />
      <Item variant="destructive" disabled={actionDisabled} onSelect={() => onAction('delete')}>
        <Trash2 className="size-3.5" />
        {t('auto.components.automations.AutomationsPage.15e0bfb13b', 'Delete')}
      </Item>
    </>
  )
}
