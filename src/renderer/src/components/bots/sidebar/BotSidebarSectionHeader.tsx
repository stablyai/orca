import React from 'react'
import { SidebarSectionHeader } from '@/components/sidebar/SidebarSectionHeader'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import type { BotSidebarEntry } from '../../../../../shared/bots/sidebar/bot-sidebar-entries'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { BotCollapsedPreview } from './rows/BotCollapsedPreview'
import { BotsCollapseAllButton } from './BotsCollapseAllButton'
import { CollapseAllFoldersButton, ExpandAllFoldersButton } from '../FolderFilterBar'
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
  foldAllFolders
}: {
  windowScoped: boolean
  flushTop?: boolean
  standalone?: boolean
  reorderable: boolean
  collapsed: boolean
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
  /** 全部展开 / 全部收起: open or fold every folder the list currently draws (always shown). */
  foldAllFolders?: { expand: () => void; collapse: () => void }
}): React.JSX.Element {
  const t = useTranslate()
  const folders = React.useContext(FolderMenuContext)
  const collapseLabel = collapsed
    ? t('bots.section.expand', 'Expand Bots')
    : t('bots.section.collapse', 'Collapse Bots')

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
            }
      }
      titleAccessory={
        !collapsed && collapseAll && !searchOpen ? (
          <BotsCollapseAllButton collapseAll={collapseAll} />
        ) : null
      }
      summary={
        collapsed ? (
          <BotCollapsedPreview facts={facts} onOpenBot={onOpenBot} onRenameBot={onRenameBot} />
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
            <ExpandAllFoldersButton
              onExpand={foldAllFolders?.expand ?? (() => {})}
              label={t('bots.folders.expandAll', 'Expand all folders')}
            />
            <CollapseAllFoldersButton
              onCollapse={foldAllFolders?.collapse ?? (() => {})}
              label={t('bots.folders.collapseAll', 'Collapse all folders')}
            />
          </>
        )
      }
    />
  )
}
