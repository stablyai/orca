import React, { useState } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { SidebarSectionHeader } from '@/components/sidebar/SidebarSectionHeader'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { BotCollapsedPreview } from './BotCollapsedPreview'
import { BotsCollapseAllButton } from './BotsCollapseAllButton'
import { BotSidebarHeaderTools } from './BotSidebarHeaderTools'
import { BotSidebarNewMenu } from './BotSidebarNewMenu'
import { LazyReuseBotTeamDialog } from './lazy-bot-dialogs'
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
  onNewGroup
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
}): React.JSX.Element {
  const t = useTranslate()
  const [reuseTeamOpen, setReuseTeamOpen] = useState(false)
  const canReuseTeam =
    !windowScoped &&
    !isPairedWebClientWindow() &&
    savedEntries.some(
      (entry) =>
        entry.kind === 'bot' && entry.bot.hostId === LOCAL_EXECUTION_HOST_ID && entry.bot.projectId
    )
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
              onReuseTeam={canReuseTeam ? () => setReuseTeamOpen(true) : undefined}
              onNewGroup={onNewGroup}
            />
            {reuseTeamOpen ? (
              <LazyReuseBotTeamDialog onClose={() => setReuseTeamOpen(false)} />
            ) : null}
          </>
        )
      }
    />
  )
}
