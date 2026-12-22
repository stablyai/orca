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
import { MenuItemBlockedReason } from '@/components/ui/menu-item-blocked-reason'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { openBotShareLink } from './sharing/bot-share-receive-open'
import { openBotTemplates } from './templates/bot-templates-open'

export function BotSidebarNewMenu({
  open,
  onOpenChange,
  canCreateGroup = false,
  onNewBot,
  onImport,
  onNewGroup,
  onNewFolder
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  canCreateGroup?: boolean
  onNewBot: () => void
  onImport: () => void
  /** Only provided in popped-out bot windows that do not render the top-level Bot Groups section. */
  onNewGroup?: () => void
  onNewFolder?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const newBotLabel = t('bots.section.newBot', 'New bot')
  const groupLabel = t('bots.groups.newGroup', 'New group')
  const newLabel = onNewFolder ? t('bots.folders.createBotMenu', 'New bot or folder') : newBotLabel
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
        {onNewGroup ? (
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
        ) : null}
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
