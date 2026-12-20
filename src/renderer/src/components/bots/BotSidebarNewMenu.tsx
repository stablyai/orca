import React from 'react'
import {
  Bot as BotIcon,
  Download,
  FolderPlus,
  LayoutTemplate,
  Link2,
  Plus,
  Users
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { openBotShareLink } from './sharing/bot-share-receive-open'
import { openBotTemplates } from './templates/bot-templates-open'

export function BotSidebarNewMenu({
  open,
  onOpenChange,
  canCreateGroup,
  onNewBot,
  onImport,
  onNewGroup,
  onNewFolder
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  canCreateGroup: boolean
  onNewBot: () => void
  onImport: () => void
  onNewGroup: () => void
  onNewFolder?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const newBotLabel = t('bots.section.newBot', 'New bot')
  const groupLabel = onNewFolder
    ? t('bots.folders.newChat', 'New group chat')
    : t('bots.groups.newGroup', 'New group')
  const newLabel = canCreateGroup
    ? onNewFolder
      ? t('bots.folders.createMenu', 'New bot, group chat or folder')
      : t('bots.section.new', 'New bot or group')
    : onNewFolder
      ? t('bots.folders.createBotMenu', 'New bot or folder')
      : newBotLabel
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="shrink-0 @max-[11rem]/bots-sidebar:-mr-1"
              data-bot-new-menu=""
              aria-label={newLabel}
            >
              <Plus className="size-3" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {newLabel}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="bottom" align="start" sideOffset={6}>
        <DropdownMenuItem onSelect={onNewBot}>
          <BotIcon />
          {newBotLabel}
        </DropdownMenuItem>
        {canCreateGroup && (
          <DropdownMenuItem onSelect={onNewGroup}>
            <Users />
            {groupLabel}
          </DropdownMenuItem>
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
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
