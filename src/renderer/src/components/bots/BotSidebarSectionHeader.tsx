import React from 'react'
import { SidebarSectionHeader } from '@/components/sidebar/SidebarSectionHeader'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { BotCollapsedPreview } from './BotCollapsedPreview'
import { BotsCollapseAllButton } from './BotsCollapseAllButton'
import { BotSidebarHeaderTools } from './BotSidebarHeaderTools'
import { BotSidebarNewMenu } from './BotSidebarNewMenu'
import type { useBotCollapseAll } from './use-bot-collapse-all'

export function BotSidebarSectionHeader({
  windowScoped,
  reorderable,
  collapsed,
  collapseLabel,
  preview,
  toggleBots,
  collapseAll,
  searchOpen,
  facts,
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
  onNewGroup,
  onNewFolder,
  leaveGroup,
  leaveTargetRef,
  leaveTargetActive,
  folderRootTarget,
  folderRootTargetRef,
  folderRootTargetActive
}: {
  windowScoped: boolean
  reorderable: boolean
  collapsed: boolean
  collapseLabel: string
  preview: { total: number; attention: number; unread: number; working: number }
  toggleBots: () => void
  collapseAll: ReturnType<typeof useBotCollapseAll>
  searchOpen: boolean
  facts: React.ComponentProps<typeof BotCollapsedPreview>['facts']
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
  onNewFolder?: () => void
  leaveGroup: { name: string; enabled: boolean } | null
  leaveTargetRef: React.RefObject<HTMLDivElement | null>
  leaveTargetActive: boolean
  folderRootTarget: boolean
  folderRootTargetRef: React.RefObject<HTMLDivElement | null>
  folderRootTargetActive: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SidebarSectionHeader
      title={t('bots.section.title', 'Bots')}
      sectionId="bots"
      reorderable={!windowScoped && reorderable}
      flushTop={windowScoped}
      fold={{
        collapsed,
        label: t(
          'bots.section.summary',
          '{{action}}, {{total}} bots, {{attention}} need you, {{unread}} unread, {{working}} working',
          {
            action: collapseLabel,
            total: preview.total,
            attention: preview.attention,
            unread: preview.unread,
            working: preview.working
          }
        ),
        tooltip: collapseLabel,
        onToggle: toggleBots
      }}
      titleAccessory={
        !collapsed && leaveGroup ? (
          <div
            ref={leaveTargetRef}
            data-bot-sidebar-leave-group=""
            className={cn(
              'absolute inset-0 z-10 flex items-center rounded-md border border-dashed border-sidebar-border bg-sidebar px-2 text-xs text-muted-foreground',
              leaveTargetActive &&
                'border-sidebar-ring bg-sidebar-accent text-sidebar-accent-foreground'
            )}
          >
            <span className="truncate">
              {leaveGroup.enabled
                ? t('bots.groups.dropToRemoveMember', 'Drop here to remove from {{name}}', {
                    name: leaveGroup.name
                  })
                : t('bots.groups.keepHostBot', 'Keep at least one bot on the group’s computer.')}
            </span>
          </div>
        ) : !collapsed && folderRootTarget ? (
          <div
            ref={folderRootTargetRef}
            data-bot-sidebar-folder-root-target=""
            className={cn(
              'absolute inset-0 z-10 flex items-center rounded-md border border-dashed border-sidebar-border bg-sidebar px-2 text-xs text-muted-foreground',
              folderRootTargetActive &&
                'border-sidebar-ring bg-sidebar-accent text-sidebar-accent-foreground'
            )}
          >
            <span className="truncate">
              {t('bots.folders.dropToMoveToTopLevel', 'Drop to top level')}
            </span>
          </div>
        ) : !collapsed && collapseAll && !searchOpen ? (
          <BotsCollapseAllButton collapseAll={collapseAll} />
        ) : null
      }
      summary={
        collapsed ? (
          <BotCollapsedPreview
            facts={facts}
            onOpenBot={onOpenBot}
            onRenameBot={onRenameBot}
            hideFolderMenu={windowScoped}
          />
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
              onNewFolder={onNewFolder}
            />
          </>
        )
      }
    />
  )
}
