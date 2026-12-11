import { Pause, Play, Plus } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { useAutomationsPageController } from '@/components/automations/use-automations-page-controller'
import {
  LazyAutomationsPageEditorDialog,
  preloadAutomationsEditorDialog
} from '@/components/automations/LazyAutomationsPageEditorDialog'
import { automationSidebarRows } from './automation-sidebar-rows'

/** Lists the user's automations beside the chat; the shared editor dialog does create and edit. */
export default function AutomationsSidebarPanel(): React.JSX.Element {
  const t = useTranslate()
  const controller = useAutomationsPageController()
  const { list, destination, editorActions, managementActions } = controller
  const rows = automationSidebarRows(list.sortedListItems)
  const newLabel = t('auto.components.automations.AutomationsPage.newAutomation', 'New Automation')
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <span className="text-sm font-medium">
          {t('auto.components.automations.AutomationsPage.77c2778945', 'Automations')}
        </span>
        <Button
          size="sm"
          variant="ghost"
          aria-label={newLabel}
          title={newLabel}
          disabled={!destination.canCreateAutomation}
          onPointerEnter={preloadAutomationsEditorDialog}
          onClick={() => editorActions.openCreateDialog()}
        >
          <Plus className="size-3.5" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
        {rows.length === 0 ? (
          <p className="px-3 py-4 text-xs text-muted-foreground">
            {t('automations.sidebar.empty', 'No automations yet.')}
          </p>
        ) : (
          <ul>
            {rows.map(({ key, name, enabled, row }) => (
              <li key={key} className="flex items-center gap-1 px-1.5">
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate rounded-md px-1.5 py-1.5 text-left text-xs hover:bg-accent"
                  onPointerEnter={preloadAutomationsEditorDialog}
                  onClick={() => void editorActions.openEditDialog(row)}
                >
                  <span className={enabled ? undefined : 'text-muted-foreground'}>{name}</span>
                </button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={
                    enabled
                      ? t('automations.sidebar.pause', 'Pause automation')
                      : t('automations.sidebar.resume', 'Resume automation')
                  }
                  onClick={() => void managementActions.toggleAutomation(row)}
                >
                  {enabled ? <Pause className="size-3" /> : <Play className="size-3" />}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <LazyAutomationsPageEditorDialog controller={controller} />
    </div>
  )
}
