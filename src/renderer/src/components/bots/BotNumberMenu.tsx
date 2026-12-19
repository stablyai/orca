import React from 'react'
import { Keyboard } from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { readBots } from '@/lib/bot-catalog'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { useShortcutKeyDetails } from '@/lib/keyboard/useShortcutLabel'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { assignBotSlot, readBotSlots } from './bot-number-slots'

export function BotNumberMenu({ bot }: { bot: BotRef }): React.JSX.Element | null {
  const t = useTranslate()
  const profileId = useAppStoreKey('activeOrcaProfileId')
  const slots = profileId ? readBotSlots(profileId) : []
  const selected = slots.indexOf(botRefKey(bot))
  const choices = slots.map((id, index) => ({ id, number: index + 1 }))
  const bots = readBots()
  const workspace = useShortcutKeyDetails('workspace.selectByIndex')
  const tab = useShortcutKeyDetails('tab.selectByIndex')
  if (!isMainWindow() || !profileId) {
    return null
  }
  const assign = (value: string): void => {
    try {
      assignBotSlot(profileId, bot, value === 'none' ? null : Number(value))
    } catch {
      toast.error(t('bots.row.slotError', 'Could not save the bot shortcut.'))
    }
  }
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <Keyboard className="size-3.5" />
        {t('bots.row.slot', 'Bot shortcut')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent>
        <ContextMenuRadioGroup
          value={selected === -1 ? 'none' : String(selected)}
          onValueChange={assign}
        >
          <ContextMenuRadioItem value="none">
            {t('bots.row.noSlot', 'Unassigned')}
          </ContextMenuRadioItem>
          {choices.map(({ id, number }) => (
            <ContextMenuRadioItem key={number} value={String(number - 1)}>
              {workspace.keys.length ? (
                <ShortcutKeyCombo
                  keys={[...workspace.keys.slice(0, -1), String(number)]}
                  size="compact"
                />
              ) : (
                number
              )}
              {id
                ? (bots.find((item) => botRefKey(item) === id)?.name ??
                  t('bots.row.unavailableSlot', 'Unavailable'))
                : null}
            </ContextMenuRadioItem>
          ))}
        </ContextMenuRadioGroup>
        <ContextMenuLabel className="max-w-64 whitespace-normal">
          {t(
            'bots.row.slotHint',
            'Assign at least one bot number to enable chat shortcuts in bot chats. Workspace numbers switch assigned bots. Tab 1 opens Home and 2–6 open side chats.'
          )}
          {tab.keys.length ? (
            <ShortcutKeyCombo
              className="ml-1"
              keys={[...tab.keys.slice(0, -1), '1–6']}
              size="compact"
            />
          ) : null}
        </ContextMenuLabel>
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}
