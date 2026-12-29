import { HostListOverflowNote } from '@/components/host-picker/HostListOverflowNote'
import { HostListSearchField } from '@/components/host-picker/HostListSearchField'
import { useBoundedHostRows } from '@/components/host-picker/use-bounded-host-rows'
import { useState } from 'react'
import { Server } from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import type { Bot } from '#shared/bot-types'
import { botErrorMessage } from '../core/bot-presentation'

type Target = { environmentId: string; name: string }

export function BotMigrationMenu({
  bot,
  chat,
  disabled,
  kind = 'context'
}: {
  bot: Bot
  chat?: string
  disabled?: boolean
  kind?: 'context' | 'dropdown'
}) {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [targets, setTargets] = useState<Target[] | null>(null)
  const [error, setError] = useState<string>()
  const rows = useBoundedHostRows(
    (targets ?? []).map((target) => ({ ...target, id: target.environmentId, label: target.name }))
  )
  const Sub = kind === 'context' ? ContextMenuSub : DropdownMenuSub
  const Trigger = kind === 'context' ? ContextMenuSubTrigger : DropdownMenuSubTrigger
  const Content = kind === 'context' ? ContextMenuSubContent : DropdownMenuSubContent
  const Item = kind === 'context' ? ContextMenuItem : DropdownMenuItem
  async function move({ environmentId, name }: Target) {
    if (
      !(await confirm({
        title: t('bots.move.title', 'Move to {{name}}?', { name }),
        subtitle: bot.name,
        description: chat
          ? t(
              'bots.move.chat',
              'The server gets this chat, the bot’s memory and skills. This chat becomes read-only here. Terminals stay here.'
            )
          : t(
              'bots.move.bot',
              'The server gets this bot, its memory, skills and chats. This bot pauses here, its enabled automations turn off and moved chats become read-only. Terminals stay here.'
            ),
        confirmLabel: t('bots.move.confirm', 'Move'),
        initialFocus: 'cancel'
      }))
    ) {
      return
    }
    const pending = toast.loading(t('bots.move.loading', 'Moving to {{name}}…', { name }))
    try {
      const receipt = await callBotRpc(
        bot,
        'bots.migrate',
        { to: environmentId, ...(chat ? { chat } : { bot: bot.id, includeChats: true }) },
        { timeoutMs: 150000 }
      )
      toast.success(
        t('bots.move.done', 'Moved to {{name}} as {{bot}}. The new bot is paused.', {
          name,
          bot: receipt.name
        }),
        { id: pending }
      )
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : botErrorMessage(reason), {
        id: pending
      })
    }
  }
  return (
    <Sub
      onOpenChange={(open) => {
        if (!open) {
          return
        }
        rows.setQuery('')
        setError(undefined)
        setTargets(null)
        void callBotRpc(bot, 'bots.migration.targets').then(setTargets, (reason) =>
          setError(botErrorMessage(reason))
        )
      }}
    >
      <Trigger disabled={disabled}>
        <Server className="size-3.5" />
        {t('bots.move.menu', 'Move to Remote Server…')}
      </Trigger>
      <Content>
        {rows.searchable ? (
          <HostListSearchField value={rows.query} onChange={rows.setQuery} inMenu />
        ) : null}
        {targets?.length ? (
          rows.shown.map((target) => (
            <Item key={target.environmentId} onSelect={() => void move(target)}>
              {target.name}
            </Item>
          ))
        ) : (
          <Item disabled>
            {error ??
              (targets
                ? t('bots.move.empty', 'No paired servers')
                : t('bots.move.find', 'Finding servers…'))}
          </Item>
        )}
        <HostListOverflowNote hiddenCount={rows.hiddenCount} />
      </Content>
    </Sub>
  )
}
