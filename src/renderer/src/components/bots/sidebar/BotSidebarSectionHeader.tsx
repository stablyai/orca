import React from 'react'
import { Mail } from 'lucide-react'
import { SidebarSectionHeader } from '@/components/sidebar/SidebarSectionHeader'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import type { BotSidebarEntry } from '../../../../../shared/bots/sidebar/bot-sidebar-entries'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { BotCollapsedPreview } from './rows/BotCollapsedPreview'
import { BotsCollapseAllButton } from './BotsCollapseAllButton'
import { BotSidebarHeaderTools } from './BotSidebarHeaderTools'
import { FolderMenuContext } from '../folders/BotFolderMenu'
import { BotSidebarNewMenu } from './BotSidebarNewMenu'
import type { useBotCollapseAll } from './use-bot-collapse-all'

export function BotSidebarSectionHeader({
  windowScoped,
  flushTop = windowScoped,
  standalone,
  reorderable,
  collapsed,
  pendingInviteCount = 0,
  preview,
  toggleBots,
  collapseAll,
  searchOpen,
  facts,
  pinned,
  onOpenBot,
  onRenameBot,
  hasEntries,
  savedEntries,
  searchButtonRef,
  onToggleSearch,
  showSearch,
  newMenuOpen,
  onNewMenuOpenChange,
  canCreateGroup,
  onNewBot,
  onImport,
  onNewGroup
}: {
  windowScoped: boolean
  flushTop?: boolean
  standalone?: boolean
  reorderable: boolean
  collapsed: boolean
  pendingInviteCount?: number
  preview: { total: number; attention: number; unread: number; working: number }
  toggleBots: () => void
  collapseAll: ReturnType<typeof useBotCollapseAll>
  searchOpen: boolean
  facts: React.ComponentProps<typeof BotCollapsedPreview>['facts']
  pinned: React.ComponentProps<typeof BotCollapsedPreview>['pinned']
  onOpenBot: () => void
  onRenameBot: (entryKey: string) => void
  hasEntries: boolean
  savedEntries: readonly BotSidebarEntry<Bot, BotGroup, FolderWorkspace>[]
  searchButtonRef: React.RefObject<HTMLButtonElement | null>
  onToggleSearch: () => void
  showSearch: boolean
  newMenuOpen: boolean
  onNewMenuOpenChange: (open: boolean) => void
  canCreateGroup: boolean
  onNewBot: () => void
  onImport: () => void
  onNewGroup: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const folders = React.useContext(FolderMenuContext)
  const collapseLabel = collapsed
    ? t('bots.section.expand', 'Expand Bots')
    : t('bots.section.collapse', 'Collapse Bots')
  const showInviteBadge = collapsed && pendingInviteCount > 0
  const summaryParams = {
    action: collapseLabel,
    total: preview.total,
    attention: preview.attention,
    unread: preview.unread,
    working: preview.working
  }
  const foldLabel =
    pendingInviteCount > 0
      ? t(
          'bots.section.summaryWithInvites',
          '{{action}}, {{total}} bots, {{attention}} need you, {{unread}} unread, {{working}} working, {{invites}} invites',
          { ...summaryParams, invites: pendingInviteCount }
        )
      : t(
          'bots.section.summary',
          '{{action}}, {{total}} bots, {{attention}} need you, {{unread}} unread, {{working}} working',
          summaryParams
        )

  return (
    <SidebarSectionHeader
      customizeSection={windowScoped ? undefined : 'bots'}
      title={t('bots.section.title', 'Bots')}
      sectionId="bots"
      reorderable={!windowScoped && reorderable}
      flushTop={flushTop}
      fold={
        standalone
          ? undefined
          : {
              collapsed,
              label: foldLabel,
              tooltip: collapseLabel,
              onToggle: toggleBots
            }
      }
      titleAccessory={
        !collapsed && collapseAll && !searchOpen ? (
          <BotsCollapseAllButton collapseAll={collapseAll} />
        ) : null
      }
      summary={
        collapsed ? (
          <>
            <BotCollapsedPreview
              facts={facts}
              pinned={pinned}
              onOpenBot={onOpenBot}
              onRenameBot={onRenameBot}
            />
            {showInviteBadge ? (
              <span
                aria-hidden="true"
                data-bot-invite-badge=""
                className="pointer-events-none inline-flex shrink-0 items-center gap-1 rounded-full bg-worktree-sidebar-accent px-1.5 py-0.5 text-2xs font-medium text-worktree-sidebar-foreground tabular-nums"
              >
                <Mail className="size-2.5 shrink-0" />
                {pendingInviteCount}
              </span>
            ) : null}
          </>
        ) : null
      }
      actions={
        collapsed ? null : (
          <>
            {hasEntries || windowScoped ? (
              <BotSidebarHeaderTools
                entries={savedEntries}
                searchOpen={searchOpen}
                searchButtonRef={searchButtonRef}
                onToggleSearch={onToggleSearch}
                showSearch={showSearch}
              />
            ) : null}
            <BotSidebarNewMenu
              open={newMenuOpen}
              onOpenChange={onNewMenuOpenChange}
              canCreateGroup={canCreateGroup}
              hideNewGroupWhenUnavailable={windowScoped}
              onNewBot={onNewBot}
              onImport={onImport}
              onNewGroup={onNewGroup}
              onNewFolder={
                folders && !windowScoped ? () => folders.edit({ kind: 'new', keys: [] }) : undefined
              }
            />
          </>
        )
      }
    />
  )
}
