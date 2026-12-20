import { Brain } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostHas } from '@/lib/bot-host-status'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { BOTS_NATIVE_MEMORY_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { botNativeMemoryOn, type Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { BotSettingsSwitch, SettingsInsetRow } from './BotSettingsRows'

export function BotNativeMemoryRow({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element | null {
  const t = useTranslate()
  const supported = useBotHostHas(bot.hostId, BOTS_NATIVE_MEMORY_RUNTIME_CAPABILITY)
  const shared = useSharedBotHostOf(bot.hostId)
  if (!supported || shared) {
    return null
  }
  const memoryTitle = t('settings.bots.nativeMemory.title', 'Orca memory')
  return (
    <SettingsInsetRow
      icon={<Brain />}
      title={memoryTitle}
      wrapDetail
      detail={t(
        'settings.bots.nativeMemory.description',
        'Use MEMORY.md in chats and keep a journal. Turning this off keeps files and past chats.'
      )}
      end={
        <BotSettingsSwitch
          checked={botNativeMemoryOn(bot)}
          aria-label={memoryTitle}
          onCheckedChange={(on) => void update({ nativeMemory: { on } })}
        />
      }
    />
  )
}
