import { MessagesSquare } from 'lucide-react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostHas } from '@/lib/bot-host-status'
import { BOTS_DEFAULT_CHAT_ROUTING_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import {
  BOT_DEFAULT_CHAT_ROUTING_MODES,
  botDefaultChatRouting,
  type Bot,
  type BotDefaultChatRouting
} from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { SettingsInsetRow } from './BotSettingsRows'

type BotDefaultChatRoutingRowProps = {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}

export function BotDefaultChatRoutingRow({
  bot,
  update
}: BotDefaultChatRoutingRowProps): React.JSX.Element | null {
  const t = useTranslate()
  const supported = useBotHostHas(bot.hostId, BOTS_DEFAULT_CHAT_ROUTING_RUNTIME_CAPABILITY)
  if (!supported) {
    return null
  }

  const routing = botDefaultChatRouting(bot)
  const title = t('bots.settingsView.defaultChatRouting.title', 'Default chat routing')
  const detail =
    routing === 'per_source_session'
      ? t(
          'bots.settingsView.defaultChatRouting.perSourceSessionDetail',
          'Each source session gets its own side chat and reuses it unless a chat is picked.'
        )
      : routing === 'new'
        ? t(
            'bots.settingsView.defaultChatRouting.newDetail',
            'Each request starts a fresh side chat unless a chat is picked.'
          )
        : t(
            'bots.settingsView.defaultChatRouting.homeDetail',
            'Workspace @mentions and requests go to Home Chat unless a chat is picked.'
          )

  const label = (mode: BotDefaultChatRouting): string =>
    mode === 'per_source_session'
      ? t('bots.settingsView.defaultChatRouting.perSourceSession', 'One chat per source session')
      : mode === 'new'
        ? t('bots.settingsView.defaultChatRouting.new', 'New chat per invocation')
        : t('bots.settingsView.defaultChatRouting.home', 'Home Chat')

  const onChange = (value: string): void => {
    const next = BOT_DEFAULT_CHAT_ROUTING_MODES.find((mode) => mode === value)
    if (next !== undefined && next !== routing) {
      void update({ defaultChatRouting: next })
    }
  }

  return (
    <SettingsInsetRow
      icon={<MessagesSquare />}
      title={title}
      detail={detail}
      wrapDetail
      wrapEnd="select"
      end={
        <Select value={routing} onValueChange={onChange}>
          <SelectTrigger size="xs" className="max-w-52" aria-label={title}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {BOT_DEFAULT_CHAT_ROUTING_MODES.map((mode) => (
              <SelectItem key={mode} value={mode}>
                {label(mode)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  )
}
