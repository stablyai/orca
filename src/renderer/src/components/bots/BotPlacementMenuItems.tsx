import React from 'react'
import { CornerDownRight, CornerLeftUp, Eye, EyeOff } from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import type { Bot } from '../../../../shared/bot-types'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'

/** A bot row's menu items that place it in this device's list: under a main bot, or hidden. */
export function BotPlacementMenuItems({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const key = botSidebarEntryKey(bot)
  const placement = useAppStoreKey('botSidebarPlacements', (placements) => placements[key])
  const setPlacement = appStoreActions.setBotSidebarPlacement
  const showHiddenBots = useAppStoreKey('botSidebarView', (view) => view.showHiddenBots)
  const setView = appStoreActions.setBotSidebarView
  const bots = useBots()
  const parent = placement?.parent
    ? bots.find((candidate) => botSidebarEntryKey(candidate) === placement.parent)
    : undefined
  const hide = (): void => {
    setPlacement(key, { hidden: true })
    if (!showHiddenBots) {
      toast(
        t('bots.placement.hiddenToast', '{{name}} is hidden from the list.', { name: bot.name }),
        {
          action: {
            label: t('bots.placement.showHidden', 'Show hidden bots'),
            onClick: () => setView({ showHiddenBots: true })
          }
        }
      )
    }
  }
  return (
    <>
      {placement?.parent ? (
        <ContextMenuItem onSelect={() => setPlacement(key, { parent: null })}>
          <CornerLeftUp className="size-3.5" />
          {parent
            ? t('bots.placement.moveOut', 'Move out of {{name}}', { name: parent.name })
            : t('bots.placement.moveToTop', 'Move to top level')}
        </ContextMenuItem>
      ) : (
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <CornerDownRight className="size-3.5" />
            {t('bots.placement.moveUnder', 'Move under')}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="w-48">
            {/* The sub-content can't take a scrollbar class itself, so long bot lists scroll here. */}
            <div className="scrollbar-sleek max-h-72 overflow-y-auto">
              <BotPlacementMainChoices
                bot={bot}
                bots={bots}
                onPick={(main) => setPlacement(key, { parent: botSidebarEntryKey(main) })}
              />
            </div>
          </ContextMenuSubContent>
        </ContextMenuSub>
      )}
      {placement?.hidden ? (
        <ContextMenuItem onSelect={() => setPlacement(key, { hidden: false })}>
          <Eye className="size-3.5" />
          {t('bots.placement.unhide', 'Show in list')}
        </ContextMenuItem>
      ) : (
        <ContextMenuItem onSelect={hide}>
          <EyeOff className="size-3.5" />
          {t('bots.placement.hide', 'Hide from list')}
        </ContextMenuItem>
      )}
    </>
  )
}

/** Bots this one can list under: any other bot that isn't itself listed under one. */
function BotPlacementMainChoices({
  bot,
  bots,
  onPick
}: {
  bot: Bot
  bots: readonly Bot[]
  onPick: (main: Bot) => void
}): React.JSX.Element {
  const t = useTranslate()
  const placements = useAppStoreKey('botSidebarPlacements')
  const key = botSidebarEntryKey(bot)
  const choices = bots.filter((candidate) => {
    const candidateKey = botSidebarEntryKey(candidate)
    return candidateKey !== key && !placements[candidateKey]?.parent
  })
  if (choices.length === 0) {
    return (
      <ContextMenuItem disabled>{t('bots.placement.noMainBots', 'No other bots')}</ContextMenuItem>
    )
  }
  return (
    <>
      {choices.map((candidate) => (
        <ContextMenuItem key={botSidebarEntryKey(candidate)} onSelect={() => onPick(candidate)}>
          <span className="truncate">{candidate.name}</span>
        </ContextMenuItem>
      ))}
    </>
  )
}
