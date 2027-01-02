import React from 'react'
import { Download, FolderPlus, History, LayoutTemplate, Link2, Plus, Users } from 'lucide-react'
import { BotFaceIcon } from '@/components/icons/BotFaceIcon'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { MenuItemBlockedReason } from '@/components/ui/menu-item-blocked-reason'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { openBotShareLink } from '../sharing/bot-share-receive-open'
import { openBotTemplates } from '../templates/bot-templates-open'
import { useRemovedHostBots } from '../host-bot-history/HostBotHistoryDialog'

export function BotSidebarNewMenu({
  open,
  onOpenChange,
  canCreateGroup,
  hideNewGroupWhenUnavailable = false,
  onNewBot,
  onImport,
  onNewGroup,
  onNewFolder
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  canCreateGroup: boolean
  hideNewGroupWhenUnavailable?: boolean
  onNewBot: () => void
  onImport: () => void
  onNewGroup: () => void
  onNewFolder?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const unified = useAppStoreKey(
    'settings',
    (settings) => !isSecondaryAppWindow() && settings?.experimentalUnifiedSidebar === true
  )
  const newBotLabel = t('bots.section.newBot', 'New bot')
  const groupLabel = onNewFolder
    ? t('bots.folders.newChat', 'New group chat')
    : t('bots.groups.newGroup', 'New group')
  const newLabel = onNewFolder
    ? t('bots.folders.createMenu', 'New bot, group chat or folder')
    : t('bots.section.new', 'New bot or group')
  // Set while bots of a removed fleet host are kept here, to move one back into use.
  const removedHostBots = useRemovedHostBots()
  return (
    <>
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          removedHostBots.onMenuOpenChange(next)
          onOpenChange(next)
        }}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant={unified ? 'ghost-muted' : 'ghost'}
                size="icon-xs"
                className="shrink-0 @max-[11rem]/bots-sidebar:-mr-1"
                data-bot-new-menu=""
                aria-label={newLabel}
              >
                <Plus className={unified ? 'size-3.5' : 'size-3'} />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {newLabel}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent side="bottom" align="start" sideOffset={6}>
          <DropdownMenuItem onSelect={onNewBot}>
            <BotFaceIcon />
            {newBotLabel}
          </DropdownMenuItem>
          {hideNewGroupWhenUnavailable && !canCreateGroup ? null : (
            <MenuItemBlockedReason
              reason={
                canCreateGroup
                  ? null
                  : t('bots.groups.needsTwoBots', 'A group needs at least two bots.')
              }
              label={groupLabel}
              side="right"
              render={(blocked) => (
                <DropdownMenuItem {...blocked} onSelect={onNewGroup}>
                  <Users />
                  {groupLabel}
                </DropdownMenuItem>
              )}
            />
          )}
          {onNewFolder && (
            <DropdownMenuItem onSelect={onNewFolder}>
              <FolderPlus />
              {t('bots.folders.new', 'New folder')}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => openBotTemplates()}>
            <LayoutTemplate />
            {t('bots.templates.browse', 'Browse templates')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => openBotShareLink(null)}>
            <Link2 />
            {t('bots.share.receive.fromLinkMenu', 'From a link…')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onImport}>
            <Download />
            {t('bots.import.menu', 'Import from another app…')}
          </DropdownMenuItem>
          {removedHostBots.open ? (
            <DropdownMenuItem onSelect={removedHostBots.open}>
              <History />
              {t('bots.hostHistory.menu', 'From a removed host…')}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {removedHostBots.dialog}
    </>
  )
}
