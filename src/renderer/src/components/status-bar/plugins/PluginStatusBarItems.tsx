import { selectFloatingWorkspaceShortcutsActive } from '@/store/slices/keybindings/floating-workspace-shortcuts-selector'
import { isPluginCommandInactiveFloatingWorkspaceAlias } from '@/lib/plugins/commands/plugin-command-floating-workspace'
import {
  isPluginCommandUnavailableBoardAlias,
  useWorkspaceBoardAvailable
} from '@/lib/plugins/commands/plugin-command-board-alias'
import { toast } from 'sonner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PluginDeclarativeIconGlyph } from '@/components/plugins/declarative/plugin-declarative-icons'
import { UsageBar } from '@/components/status-bar/usage/usage-meter'
import { executePluginCommand } from '@/lib/plugins/commands/plugin-command-execution'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { pluginCommandUnavailableReason } from '@/components/plugins/page/plugin-contribution-action-availability'
import {
  usePluginStatusBarItems,
  type ActivePluginStatusBarItem
} from '@/store/plugins/status-bar/plugin-status-bar-items'

const ITEM_CLASS =
  'inline-flex items-center gap-1 rounded px-1 py-0.5 text-muted-foreground data-[pressable=true]:cursor-pointer data-[pressable=true]:hover:bg-accent/70 data-[pressable=true]:hover:text-foreground data-[tone=accent]:text-primary data-[tone=danger]:text-destructive data-[tone=success]:text-status-success data-[tone=warning]:text-status-warning-text'

function runItemCommand(item: ActivePluginStatusBarItem): void {
  if (!item.command) {
    return
  }
  void executePluginCommand(item.command, 'plugin-palette').catch(() => {
    toast.error(translate('auto.App.pluginCommandFailed', 'Could not run the plugin command.'))
  })
}

function PluginStatusBarItem({ item }: { item: ActivePluginStatusBarItem }): React.JSX.Element {
  const t = useTranslate()
  const activeWorktreeId = useAppStore((state) => state.activeWorktreeId)
  // Why: palette and shortcuts skip workspace commands with no workspace; pressing must too.
  const unavailable = item.command
    ? pluginCommandUnavailableReason(item.command, activeWorktreeId, t)
    : null
  const tooltip = unavailable ? `${item.tooltip} · ${unavailable}` : item.tooltip
  const content = (
    <>
      {item.icon ? <PluginDeclarativeIconGlyph name={item.icon} className="size-3" /> : null}
      {item.meters?.map((meter, index) => (
        <span
          // oxlint-disable-next-line react-doctor/no-array-index-as-key -- meters are positional data with no identity of their own.
          key={index}
          role="meter"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(meter.value * 100)}
          aria-label={meter.label ?? item.tooltip}
          className="inline-flex"
        >
          {/* Why 'used': the plugin's value is the fill; the user's Used/Left setting is for Orca's own usage. */}
          <UsageBar usedPercent={meter.value * 100} display="used" className="h-1.5 w-8 shrink-0" />
        </span>
      ))}
      {item.text !== undefined ? <span className="text-[11px]">{item.text}</span> : null}
    </>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {item.command ? (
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

/** Items enabled plugins declare in `contributes.statusBarItems`. */
export function PluginStatusBarItems(): React.JSX.Element {
  const items = usePluginStatusBarItems()
  const floatingWorkspaceShortcutsActive = useAppStore(selectFloatingWorkspaceShortcutsActive)
  const workspaceBoardAvailable = useWorkspaceBoardAvailable()
  return (
    <>
      {items
        // An item whose press runs an inactive floating action would do nothing, so it is left out.
        .filter(
          (item) =>
            !item.command ||
            (!isPluginCommandInactiveFloatingWorkspaceAlias(
              item.command,
              floatingWorkspaceShortcutsActive
            ) &&
              !isPluginCommandUnavailableBoardAlias(item.command, workspaceBoardAvailable))
        )
        .map((item) => (
          <PluginStatusBarItem key={item.key} item={item} />
        ))}
    </>
  )
}
