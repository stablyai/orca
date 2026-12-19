import React from 'react'
import { ArrowUpToLine, Check, Layers, Plus } from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import {
  assignBotToSquad,
  BOT_SQUAD_MAX_MEMBERS,
  squadForBotKey
} from '../../../../shared/bots/bot-squads'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { appStoreActions } from '@/store/actions'

export function BotMoveToSquadSubmenu({
  bot,
  onCreateSquadWithBot
}: {
  bot: Bot
  onCreateSquadWithBot?: (botKey: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const squads = useAppStoreKey('botSquads')
  const setBotSquads = appStoreActions.setBotSquads
  const botKey = botSidebarEntryKey(bot)
  const currentSquad = squadForBotKey(squads, botKey)
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <Layers className="size-3.5" />
        {t('bots.squads.moveToSquad', 'Move to Squad')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-48">
        {currentSquad ? (
          <>
            <ContextMenuItem onSelect={() => setBotSquads(assignBotToSquad(squads, botKey, null))}>
              <ArrowUpToLine className="size-3.5" />
              {t('bots.squads.topLevel', 'Top level (no squad)')}
            </ContextMenuItem>
            {squads.length > 0 ? <ContextMenuSeparator /> : null}
          </>
        ) : null}
        {squads.map((squad) => {
          const isCurrent = currentSquad?.id === squad.id
          const isFull = !isCurrent && squad.memberKeys.length >= BOT_SQUAD_MAX_MEMBERS
          return (
            <ContextMenuItem
              key={squad.id}
              disabled={isCurrent || isFull}
              onSelect={() => {
                const live = useAppStore.getState().botSquads
                const target = live.find((entry) => entry.id === squad.id)
                if (
                  target &&
                  !target.memberKeys.includes(botKey) &&
                  target.memberKeys.length >= BOT_SQUAD_MAX_MEMBERS
                ) {
                  toast.error(
                    t(
                      'bots.squads.squadFullToast',
                      'Squad “{{name}}” already has the maximum of {{max}} bots.',
                      { name: target.name, max: BOT_SQUAD_MAX_MEMBERS }
                    )
                  )
                  return
                }
                setBotSquads(assignBotToSquad(live, botKey, squad.id))
              }}
            >
              <span className="flex size-3.5 shrink-0 items-center justify-center">
                {isCurrent ? <Check className="size-3.5" /> : null}
              </span>
              <span className="min-w-0 flex-1 truncate">{squad.name}</span>
              {isFull ? (
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {t('bots.squads.fullTag', 'Full')}
                </span>
              ) : null}
            </ContextMenuItem>
          )
        })}
        {onCreateSquadWithBot ? (
          <>
            {squads.length > 0 || currentSquad ? <ContextMenuSeparator /> : null}
            <ContextMenuItem onSelect={() => onCreateSquadWithBot(botKey)}>
              <Plus className="size-3.5" />
              {t('bots.squads.newSquadMenu', 'New squad…')}
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}
