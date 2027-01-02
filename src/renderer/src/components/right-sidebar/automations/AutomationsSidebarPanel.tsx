import { Pause, Play, Plus } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { useAutomationsPageController } from '@/components/automations/use-automations-page-controller'
import {
  LazyAutomationsPageEditorDialog,
  preloadAutomationsEditorDialog
} from '@/components/automations/LazyAutomationsPageEditorDialog'
import { AutomationOwnerConflictNotice } from '@/components/automations/hosts/AutomationOwnerConflictNotice'
import {
  automationHostRecoveryActions,
  recoveryActionLabel
} from '@/components/automations/hosts/automation-host-status-descriptors'
import { automationSidebarRows } from './automation-sidebar-rows'
import {
  automationSidebarFailedHosts,
  automationSidebarHasLoadingHosts
} from './automation-sidebar-state'

/** Lists the user's automations beside the chat; the shared editor dialog does create and edit. */
export default function AutomationsSidebarPanel(): React.JSX.Element {
  const t = useTranslate()
  const controller = useAutomationsPageController({
    processPendingNavigation: false,
    enableContextualTour: false
  })
  const { list, local, destination, editorActions, managementActions, pageRefresh } = controller
  const { ownerAction, setOwnerAction } = local
  const rows = automationSidebarRows(list.sortedListItems)
  const showHostLabels = list.hostCatalog.resolution.effective.kind === 'all'
  const failedHosts = automationSidebarFailedHosts(list.hostCatalog.entries)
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
        {list.hostCatalog.resolution.effective.kind !== 'all' ? (
          <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground">
            <span>
              {t('automations.sidebar.oneHost', 'Showing {{host}} only.', {
                host:
                  list.hostCatalog.resolution.entry?.label ??
                  t('auto.components.automations.emptyState.unknownHost', 'this host')
              })}
            </span>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => list.hostCatalog.selectHost({ kind: 'all' })}
            >
              {t('automations.sidebar.allHosts', 'All hosts')}
            </Button>
          </div>
        ) : null}
        {failedHosts.map((entry) => {
          const action = automationHostRecoveryActions(entry).authority
          return (
            <div
              key={entry.stableKey}
              className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground"
            >
              <span>
                {t(
                  'automations.sidebar.hostLoadFailed',
                  'Unable to load automations from {{host}}.',
                  {
                    host: entry.label
                  }
                )}
              </span>
              <Button
                size="xs"
                variant="ghost"
                disabled={!action}
                onClick={() => {
                  if (action) {
                    list.hostCatalog.recover(action, entry)
                  }
                }}
              >
                {action ? recoveryActionLabel(action, t) : t('automations.sidebar.retry', 'Retry')}
              </Button>
            </div>
          )
        })}
        {ownerAction?.notice ? (
          <AutomationOwnerConflictNotice
            notice={ownerAction.notice}
            className="m-2"
            onRecover={(action) => {
              setOwnerAction(null)
              list.hostCatalog.recover(action, ownerAction.host)
              if (action === 'retry') {
                void pageRefresh.refresh()
              }
            }}
            onDismiss={() => setOwnerAction(null)}
          />
        ) : null}
        {rows.length === 0 ? (
          <div className="px-3 py-4 text-xs text-muted-foreground">
            {automationSidebarHasLoadingHosts(list.hostCatalog.entries) ||
            (local.isLoading && !local.hasCompletedInitialLoad) ? (
              t('automations.sidebar.loading', 'Loading automations…')
            ) : local.failedAuthorityKeys.size > 0 ? (
              <>
                <p>{t('automations.sidebar.loadFailed', "Couldn't load automations.")}</p>
                <Button
                  size="sm"
                  variant="ghost"
                  className="mt-1"
                  onClick={() => void pageRefresh.refresh()}
                >
                  {t('automations.sidebar.retry', 'Retry')}
                </Button>
              </>
            ) : (
              t('automations.sidebar.empty', 'No local automations yet.')
            )}
          </div>
        ) : (
          <ul>
            {rows.map(({ key, name, enabled, hostLabel, row }) => (
              <li key={key} className="flex items-center gap-1 px-1.5">
                <button
                  type="button"
                  className="min-w-0 flex-1 rounded-md px-1.5 py-1.5 text-left text-xs hover:bg-accent"
                  onPointerEnter={preloadAutomationsEditorDialog}
                  onClick={() => void editorActions.openEditDialog(row)}
                >
                  <span className={`block truncate ${enabled ? '' : 'text-muted-foreground'}`}>
                    {name}
                  </span>
                  {showHostLabels && hostLabel ? (
                    <span className="block truncate text-muted-foreground">{hostLabel}</span>
                  ) : null}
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
