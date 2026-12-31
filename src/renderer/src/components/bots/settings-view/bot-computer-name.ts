import { useTranslate } from '@/i18n/use-translate'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import type { Bot } from '#shared/bot-types'
import { getLocalExecutionHostLabel } from '#shared/execution-host/execution-host'
import { useBotHostLabel } from '../hosts/use-bot-host-label'

/** This computer's label, as Settings › Bots names its group; the server's name for a paired one. */
export function useBotComputerName(bot: Pick<Bot, 'hostId'>): string {
  const t = useTranslate()
  return (
    useBotHostLabel(bot.hostId) ?? translateLocalExecutionHostLabel(getLocalExecutionHostLabel(), t)
  )
}
