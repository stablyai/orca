import React from 'react'
import { Building2, Settings2, Trash2 } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { WORKTREE_CARD_SURFACE_CLASS_NAME } from '@/components/sidebar/workspace-card/surface/worktree-card-surface'
import { formatShortTimeAgo } from '../../../../shared/time-format/short-time-ago'
import { useNow } from '@/lib/window-activity/use-now'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import type { Office } from '../../../../shared/offices/office-record'
import { deleteOfficeWithUndo } from './office-delete'
import { useOfficeBotModeLabel } from './office-bot-mode'

/** An office's picture: the same rounded tile a bot's face sits in. */
export function OfficeTile({ className }: { className?: string }): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={cn(
        'flex size-5 shrink-0 items-center justify-center rounded-[5px] bg-foreground/[0.08] text-foreground',
        className
      )}
    >
      <Building2 className="size-3" />
    </span>
  )
}

/** One office in the sidebar, two lines like a bot's row: its name and age, then who works there. */
export function SidebarOfficeRow({ office }: { office: Office }): React.JSX.Element {
  const t = useTranslate()
  const now = useNow(60_000)
  const modeLabel = useOfficeBotModeLabel()
  const { isActive, openOffice, setOfficeDialog } = useAppStore(
    useShallow((s) => ({
      isActive: s.activeView === 'office' && s.activeOfficeId === office.id,
      openOffice: s.openOffice,
      setOfficeDialog: s.setOfficeDialog
    }))
  )
  const members = office.members.filter((member) => member.enabled)
  const latest = office.posts.at(-1)
  const line =
    latest?.text.replace(/\s+/g, ' ') ??
    (office.bot.mode === 'off'
      ? t('office.row.members', '{{count}} agents', {
          count: members.length,
          defaultValue_one: '{{count}} agent'
        })
      : t('office.row.membersWithBot', '{{count}} agents · Orca Bot {{mode}}', {
          count: members.length,
          mode: modeLabel(office.bot.mode),
          defaultValue_one: '{{count}} agent · Orca Bot {{mode}}'
        }))
  const open = (): void => openOffice(office.id)
  return (
    // The list item holds a control, so assistive technology announces the row as one that opens.
    <div role="listitem">
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            role="button"
            tabIndex={0}
            data-worktree-card-surface="true"
            data-worktree-card-active={isActive ? 'primary' : undefined}
            aria-current={isActive ? 'page' : undefined}
            className={cn(
              WORKTREE_CARD_SURFACE_CLASS_NAME,
              'flex cursor-pointer items-center pt-1.25 pr-2 pb-1.25 pl-1.25 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring',
              !isActive && 'worktree-sidebar-card-hover'
            )}
            onClick={open}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                open()
              }
            }}
          >
            <OfficeTile className="mr-2" />
            <div className="flex min-w-0 flex-1 flex-col justify-center">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate text-[13px] leading-5">{office.name}</span>
                {latest ? (
                  <span className="ml-auto shrink-0 text-3xs leading-none text-muted-foreground tabular-nums">
                    {formatShortTimeAgo(latest.at, now)}
                  </span>
                ) : null}
              </div>
              <div className="flex min-w-0 items-center gap-1 text-2xs leading-4 text-muted-foreground">
                <span className="flex shrink-0 items-center gap-0.5" aria-hidden>
                  {members.slice(0, 4).map((member) => (
                    <AgentTypeIcon key={member.agent} agentType={member.agent} size={10} />
                  ))}
                </span>
                <span className="min-w-0 truncate">{line}</span>
              </div>
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-52">
          <ContextMenuItem onSelect={() => setOfficeDialog({ officeId: office.id })}>
            <Settings2 className="size-3.5" />
            {t('office.row.settings', 'Office Settings…')}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem variant="destructive" onSelect={() => deleteOfficeWithUndo(office)}>
            <Trash2 className="size-3.5" />
            {t('office.row.delete', 'Delete Office')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </div>
  )
}
