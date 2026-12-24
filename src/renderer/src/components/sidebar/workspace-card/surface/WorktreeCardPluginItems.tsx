import React from 'react'
import { toast } from 'sonner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PluginDeclarativeIconGlyph } from '@/components/plugins/declarative/plugin-declarative-icons'
import { executePluginCommand } from '@/lib/plugins/commands/plugin-command-execution'
import { translate } from '@/i18n/i18n'
import {
  usePluginWorkspaceItems,
  type ActivePluginWorkspaceItem
} from '@/store/plugins/workspace-items/plugin-workspace-items'
import type { Worktree } from '../../../../../../shared/worktree/types'

const ROW_CLASS =
  'flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 text-left text-[11px] text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none data-[tone=accent]:text-primary data-[tone=danger]:text-destructive data-[tone=success]:text-status-success data-[tone=warning]:text-status-warning-text'

const BADGE_CLASS =
  'ml-auto shrink-0 rounded bg-muted px-1 text-[10px] leading-tight text-muted-foreground data-[tone=accent]:bg-primary/15 data-[tone=accent]:text-primary data-[tone=danger]:bg-destructive/15 data-[tone=danger]:text-destructive data-[tone=success]:bg-status-success/15 data-[tone=success]:text-status-success data-[tone=warning]:bg-status-warning/15 data-[tone=warning]:text-status-warning-text'

function runWorkspaceItem(item: ActivePluginWorkspaceItem): void {
  const args = {
    workspaceId: item.workspaceId,
    itemId: item.id,
    ...(item.args ? { args: item.args } : {})
  }
  void executePluginCommand(item.command, 'plugin-palette', args).catch(() => {
    toast.error(translate('auto.App.pluginCommandFailed', 'Could not run the plugin command.'))
  })
}

function stopCardEvent(event: React.SyntheticEvent): void {
  event.stopPropagation()
}

export function WorktreeCardPluginItems({
  worktree
}: {
  worktree: Pick<Worktree, 'id' | 'identity'>
}): React.JSX.Element | null {
  const items = usePluginWorkspaceItems(worktree)
  if (items.length === 0) {
    return null
  }
  return (
    <div
      className="mt-1 flex flex-col gap-0.5 px-1"
      data-worktree-plugin-items=""
      onClick={stopCardEvent}
      onPointerDown={stopCardEvent}
    >
      {items.map((item) => {
        const button = (
          <button
            type="button"
            className={ROW_CLASS}
            data-worktree-plugin-item={item.key}
            data-tone={item.tone}
            onClick={(event) => {
              event.stopPropagation()
              runWorkspaceItem(item)
            }}
          >
            {item.icon ? (
              <PluginDeclarativeIconGlyph name={item.icon} className="size-3 shrink-0" />
            ) : null}
            <span className="min-w-0 truncate">{item.text}</span>
            {item.badge ? (
              <span className={BADGE_CLASS} data-tone={item.tone}>
                {item.badge}
              </span>
            ) : null}
          </button>
        )
        return item.tooltip ? (
          <Tooltip key={item.key}>
            <TooltipTrigger asChild>{button}</TooltipTrigger>
            <TooltipContent side="right" sideOffset={6}>
              {item.tooltip}
            </TooltipContent>
          </Tooltip>
        ) : (
          <React.Fragment key={item.key}>{button}</React.Fragment>
        )
      })}
    </div>
  )
}
