import { selectFloatingWorkspaceShortcutsActive } from '@/store/slices/keybindings/floating-workspace-shortcuts-selector'
import { isPluginCommandInactiveFloatingWorkspaceAlias } from '@/lib/plugins/commands/plugin-command-floating-workspace'
import {
  isPluginCommandUnavailableBoardAlias,
  useWorkspaceBoardAvailable
} from '@/lib/plugins/commands/plugin-command-board-alias'
import {
  isRightSidebarAction,
  isRightSidebarActionUnavailable
} from '@/lib/plugins/commands/plugin-command-right-sidebar-alias'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { toast } from 'sonner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PluginDeclarativeIconGlyph } from '@/components/plugins/declarative/plugin-declarative-icons'
import { executePluginCommand } from '@/lib/plugins/commands/plugin-command-execution'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useAppStoreKey, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { pluginCommandUnavailableReason } from '@/components/plugins/page/plugin-contribution-action-availability'
import {
  canRevealPluginPanel,
  pluginPanelLauncherUnavailableReason
} from '@/lib/plugins/panels/plugin-panel-launcher-availability'
import { showPluginPanel } from '@/lib/plugins/panels/show-plugin-panel'
import {
  usePluginStatusBarItems,
  type ActivePluginStatusBarItem
} from '@/store/plugins/status-bar/plugin-status-bar-items'
import type { PluginStatusBarItemAlignment } from '../../../../../shared/plugins/contributions/plugin-status-bar-item-contribution'
import { attachSidewaysWheel } from '../../tab-bar/strip/tab-strip-scroll-metrics'

const ITEM_CLASS =
  'inline-flex items-center gap-1 rounded px-1 py-0.5 text-muted-foreground data-[pressable=true]:cursor-pointer data-[pressable=true]:hover:bg-accent/70 data-[pressable=true]:hover:text-foreground data-[tone=accent]:text-primary data-[tone=danger]:text-destructive data-[tone=success]:text-status-success data-[tone=warning]:text-status-warning-text'

function runItemCommand(item: ActivePluginStatusBarItem): void {
  if (item.panel) {
    void showPluginPanel(item.panel)
    return
  }
  if (!item.command) {
    return
  }
  void executePluginCommand(item.command, 'plugin-palette').catch(() => {
    toast.error(translate('auto.App.pluginCommandFailed', 'Could not run the plugin command.'))
  })
}

function PluginStatusBarItem({
  item,
  unavailableOnPage = false
}: {
  item: ActivePluginStatusBarItem
  unavailableOnPage?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  // Why: palette and shortcuts skip workspace commands with no workspace; pressing must too.
  const panelAllowed = useAppStoreFieldsWhen(
    Boolean(item.panel),
    [
      'activeView',
      'previousViewBeforeSettings',
      'activePendingCreationId',
      'pendingWorktreeCreations'
    ],
    canRevealPluginPanel,
    true
  )
  const unavailable =
    unavailableOnPage || !panelAllowed
      ? t('statusBar.plugins.unavailableOnPage', 'Not available on this page')
      : item.command
        ? pluginCommandUnavailableReason(item.command, activeWorktreeId, t)
        : pluginPanelLauncherUnavailableReason(item.panel, activeWorktreeId, t)
  const tooltip = unavailable ? `${item.tooltip} · ${unavailable}` : item.tooltip
  const content = (
    <>
      {item.icon ? <PluginDeclarativeIconGlyph name={item.icon} className="size-3" /> : null}
      {item.text !== undefined ? <span className="text-[11px]">{item.text}</span> : null}
    </>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {item.command || item.panel ? (
          <button
            type="button"
            className={ITEM_CLASS}
            data-tone={item.tone}
            data-pressable={unavailable ? 'false' : 'true'}
            aria-disabled={unavailable ? true : undefined}
            aria-label={item.text ? `${item.text}, ${tooltip}` : tooltip}
            onClick={() => {
              if (!unavailable) {
                runItemCommand(item)
              }
            }}
          >
            {content}
          </button>
        ) : (
          <span className={ITEM_CLASS} data-tone={item.tone} aria-label={item.tooltip}>
            {content}
          </span>
        )}
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

// Why: stays visible (keeping its live text) but disabled where the right sidebar can't open.
// Only these items subscribe to the page, so a view switch re-renders just them.
function RightSidebarAliasStatusBarItem({
  item,
  action
}: {
  item: ActivePluginStatusBarItem
  action: string
}): React.JSX.Element {
  const unavailableOnPage = useAppStore((state) =>
    isRightSidebarActionUnavailable(action, {
      activeView: state.activeView,
      creationLayoutActive: selectWorktreeCreationSurfaceShown(state)
    })
  )
  return <PluginStatusBarItem item={item} unavailableOnPage={unavailableOnPage} />
}

/** Items enabled plugins declare in `contributes.statusBarItems`. */
export function PluginStatusBarItems({
  alignment = 'right'
}: {
  alignment?: PluginStatusBarItemAlignment
}): React.JSX.Element | null {
  const items = usePluginStatusBarItems()
  const floatingWorkspaceShortcutsActive = useAppStore(selectFloatingWorkspaceShortcutsActive)
  const workspaceBoardAvailable = useWorkspaceBoardAvailable()
  // An item whose press runs an inactive floating action would do nothing, so it is left out.
  const visibleItems = items.filter(
    (item) =>
      item.alignment === alignment &&
      (!item.command ||
        (!isPluginCommandInactiveFloatingWorkspaceAlias(
          item.command,
          floatingWorkspaceShortcutsActive
        ) &&
          !isPluginCommandUnavailableBoardAlias(item.command, workspaceBoardAvailable)))
  )
  if (visibleItems.length === 0) {
    return null
  }
  const segments = visibleItems.map((item) => {
    const handler = item.command?.handler
    return handler?.type === 'built-in' && isRightSidebarAction(handler.action) ? (
      <RightSidebarAliasStatusBarItem key={item.key} item={item} action={handler.action} />
    ) : (
      <PluginStatusBarItem key={item.key} item={item} />
    )
  })
  if (alignment === 'left') {
    return (
      // Why: gives way before right-side segments once usage reaches its floor; inner end padding stands in for the row gap.
      <div
        ref={attachSidewaysWheel}
        data-plugin-status-bar-group="left"
        className="-ms-1 -me-4 flex min-w-0 max-w-[35%] shrink-[999] items-center self-stretch overflow-x-auto scrollbar-none"
      >
        <div className="flex w-max items-center gap-3 ps-1 pe-4">{segments}</div>
      </div>
    )
  }
  return <>{segments}</>
}
