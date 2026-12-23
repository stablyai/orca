import React from 'react'
import { Download, FolderPlus, LayoutTemplate, Link2, Plus, Settings, Users } from 'lucide-react'
import { BotFaceIcon } from '@/components/icons/BotFaceIcon'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { MenuItemBlockedReason } from '@/components/ui/menu-item-blocked-reason'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { openBotShareLink } from './sharing/bot-share-receive-open'
import { openBotTemplates } from './templates/bot-templates-open'
import { useBotGroupPresets, type BotGroupPreset } from './bot-group-presets'
import { useBots } from '@/lib/bot-catalog'
import type { Bot } from '../../../../shared/bot-types'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { presetPick } from './bot-group-members-dialog-roster'
import { BotGroupPresetsDialog } from './BotGroupPresetsDialog'

export function BotSidebarNewMenu({
  open,
  onOpenChange,
  canCreateGroup,
  hideNewGroupWhenUnavailable = false,
  onNewBot,
  onImport,
  onNewGroup,
  onNewFolder,
  bots: windowBots
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  canCreateGroup: boolean
  hideNewGroupWhenUnavailable?: boolean
  onNewBot: () => void
  onImport: () => void
  onNewGroup: (preset?: BotGroupPreset) => void
  onNewFolder?: () => void
  /** The bots this sidebar can start a group with; all listed bots when absent. */
  bots?: readonly Bot[]
}): React.JSX.Element {
  const t = useTranslate()
  const newBotLabel = t('bots.section.newBot', 'New bot')
  const groupLabel = onNewFolder
    ? t('bots.folders.newChat', 'New group chat')
    : t('bots.groups.newGroup', 'New group')
  const presets = useBotGroupPresets()
  const [managingPresets, setManagingPresets] = React.useState(false)
  const needsTwo = t('bots.groups.needsTwoBots', 'A group needs at least two bots.')
  const blockedReason = canCreateGroup ? null : needsTwo
  const newGroupLabel = t('bots.groups.presets.custom', 'New group…')
  const listedBots = useBots()
  const bots = windowBots ?? listedBots
  const canMix = !isPairedWebClientWindow()
  const presetReason = (preset: BotGroupPreset): string | null =>
    blockedReason ??
    (preset.botKeys.length < 2 ? needsTwo : null) ??
    (presetPick(preset.botKeys, bots, canMix).length === preset.botKeys.length
      ? null
      : t(
          'bots.groups.presets.botsGone',
          'A bot in this preset is deleted or not available. Edit the preset in Preset settings.'
        ))
  const newLabel = onNewFolder
    ? t('bots.folders.createMenu', 'New bot, group chat or folder')
    : t('bots.section.new', 'New bot or group')
  return (
    <>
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
            <BotFaceIcon />
            {newBotLabel}
          </DropdownMenuItem>
          {presets.length > 0 ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Users />
                {groupLabel}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent scrollable>
                <MenuItemBlockedReason
                  reason={blockedReason}
                  label={newGroupLabel}
                  side="right"
                  render={(blocked) => (
                    <DropdownMenuItem {...blocked} onSelect={() => onNewGroup()}>
                      <Plus />
                      {newGroupLabel}
                    </DropdownMenuItem>
                  )}
                />
                <DropdownMenuSeparator />
                {presets.map((preset) => (
                  <MenuItemBlockedReason
                    key={preset.id}
                    reason={presetReason(preset)}
                    label={preset.name}
                    side="right"
                    render={(blocked) => (
                      <DropdownMenuItem {...blocked} onSelect={() => onNewGroup(preset)}>
                        <Users />
                        <span className="truncate">{preset.name}</span>
                      </DropdownMenuItem>
                    )}
                  />
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setManagingPresets(true)}>
                  <Settings />
                  {t('bots.groups.presets.settings', 'Preset settings…')}
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : hideNewGroupWhenUnavailable && !canCreateGroup ? null : (
            <MenuItemBlockedReason
              reason={blockedReason}
              label={groupLabel}
              side="right"
              render={(blocked) => (
                <DropdownMenuItem {...blocked} onSelect={() => onNewGroup()}>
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
        </DropdownMenuContent>
      </DropdownMenu>
      {managingPresets ? <BotGroupPresetsDialog onClose={() => setManagingPresets(false)} /> : null}
    </>
  )
}
