import { toast } from 'sonner'
import type { Translate } from '@/i18n/use-translate'
import type { BotMoveStart } from '#shared/rpc-contract/bot-move-start'
import type { Bot } from '#shared/bot-types'
import { openBotHome, readHostBots, subscribeToBotChanges } from '@/lib/bot-catalog'
import { isOthersBot } from '@/lib/bots/others-bot'
import { ownBotHost } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import { runBotMove } from './bot-move-runs'
import { botMovedText } from './bot-move-words'

const READY_MS = 30_000

/** This computer's own bot, once it is ready for its new owner. Undefined: it takes longer than anybody waits. */
async function ownBotReady(botId: string) {
  const { hostId } = ownBotHost()
  const find = () => readHostBots(hostId).find((bot) => bot.id === botId && !isOthersBot(bot))
  const { promise, resolve } = Promise.withResolvers<Bot | undefined>()
  const look = () => {
    const bot = find()
    if (bot) {
      resolve(bot)
    }
  }
  const stop = subscribeToBotChanges(look)
  const late = setTimeout(() => resolve(undefined), READY_MS)
  look()
  return await promise.finally(() => {
    stop()
    clearTimeout(late)
  })
}

/** The shared bot's page closes as it goes, so whoever said yes there goes on in the bot that came. */
async function openOwnBot(botId: string, page: string | null) {
  const bot = await ownBotReady(botId)
  await useAppStore
    .getState()
    .fetchFolderWorkspaces({ runtimeEnvironmentId: null, withGroups: true })
  const { activeView, activeWorktreeId } = useAppStore.getState()
  const isStillThere = activeWorktreeId === null || activeWorktreeId === page
  if (bot && activeView === 'terminal' && isStillThere) {
    openBotHome(bot)
    return true
  }
  return false
}

/** Starts a move and says in this window that the bot is there. All else is said above its message box. */
export async function startBotMove(t: Translate, name: string, params: BotMoveStart) {
  const page = useAppStore.getState().activeWorktreeId
  const end = await runBotMove(params)
  if (end.result === 'moved') {
    const isOpen =
      params.offer &&
      (await openOwnBot(params.botId, page).catch((error: unknown) => {
        console.warn('[bots] could not open the bot that came', error)
        return false
      }))
    // Its own page says so already.
    if (!isOpen) {
      toast.success(botMovedText(t, name, params))
    }
  }
}
