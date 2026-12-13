import { toast } from 'sonner'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PluginDeclarativeIconGlyph } from '@/components/plugins/declarative/plugin-declarative-icons'
import { pluginCommandUnavailableReason } from '@/components/plugins/page/plugin-contribution-action-availability'
import { executePluginCommand } from '@/lib/plugins/commands/plugin-command-execution'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import type {
  ActivePluginStatusBarItem,
  ActivePluginStatusBarMenuEntry
} from '@/store/plugins/status-bar/plugin-status-bar-items'

const NOTE_CLASS = {
  neutral: 'flex items-center gap-2 px-2 py-1.5 text-xs',
  accent: 'flex items-center gap-2 px-2 py-1.5 text-xs text-primary',
  success: 'flex items-center gap-2 px-2 py-1.5 text-xs text-status-success',
  warning: 'flex items-center gap-2 px-2 py-1.5 text-xs text-status-warning-text',
  danger: 'flex items-center gap-2 px-2 py-1.5 text-xs text-destructive'
} as const

// Why on the content, not the row: DropdownMenuItem owns its colour.
const ROW_TONE_CLASS = {
  neutral: '',
  accent: 'text-primary',
  success: 'text-status-success',
  warning: 'text-status-warning-text',
  danger: 'text-destructive'
} as const

type MenuRow = Extract<ActivePluginStatusBarMenuEntry, { kind: 'row' }>

function MenuRowContent({ row }: { row: MenuRow }): React.JSX.Element {
  return (
    <>
      {row.icon ? (
        <PluginDeclarativeIconGlyph
          name={row.icon}
          className={`size-3.5 shrink-0 ${ROW_TONE_CLASS[row.tone]}`}
        />
      ) : null}
      <span className={`min-w-0 truncate ${ROW_TONE_CLASS[row.tone]}`}>{row.label}</span>
      {row.detail ? (
        <span className="ms-auto ps-3 text-[11px] text-muted-foreground">{row.detail}</span>
      ) : null}
    </>
  )
}

function runRowCommand(row: MenuRow): void {
  if (!row.command) {
    return
  }
  void executePluginCommand(row.command, 'plugin-palette').catch(() => {
    toast.error(translate('auto.App.pluginCommandFailed', 'Could not run the plugin command.'))
  })
}

/** Opens the menu a worker set with `statusBar.update({ menu })`; its rows run plugin commands. */
export function PluginStatusBarMenu({
  item,
  tooltip,
  children
}: {
  item: ActivePluginStatusBarItem
  tooltip: string
  children: React.ReactNode
}): React.JSX.Element {
  const activeWorktreeId = useAppStore((state) => state.activeWorktreeId)
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {tooltip}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        side="top"
        align="end"
        density="compact"
        className="max-w-80"
        aria-label={item.menuTitle ?? item.pluginName}
      >
        {item.menuTitle ? <DropdownMenuLabel>{item.menuTitle}</DropdownMenuLabel> : null}
        {item.menu.map((entry) => {
          if (entry.kind === 'separator') {
            return <DropdownMenuSeparator key={entry.key} />
          }
          if (!entry.command) {
            // Why: a row with no command is information, so it is not a focusable menu item.
            return (
              <div key={entry.key} role="presentation" className={NOTE_CLASS[entry.tone]}>
                <MenuRowContent row={entry} />
              </div>
            )
          }
          const unavailable = pluginCommandUnavailableReason(entry.command, activeWorktreeId)
          return (
            <DropdownMenuItem
              key={entry.key}
              disabled={entry.disabled || Boolean(unavailable)}
              title={unavailable ?? undefined}
              onSelect={() => runRowCommand(entry)}
            >
              <MenuRowContent row={entry} />
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
