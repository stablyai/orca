import { AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS } from '../../../src/shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { readAllListedHostBots, subscribeHostBots } from '../bots/host-bot-store'
import { hostBotsKey } from '../bots/host-bots-read'
import { loadStoredHostProfiles } from '../host-catalog/host-metadata-store'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { deliverShortcutSend, type ShortcutDelivery } from './deliver-shortcut-send'
import type { ShortcutSend } from './pending-shortcut-sends'

// Time for a just-connected computer's bots to be read; past it, the send uses the saved bot.
const LISTING_WAIT_MS = 10_000

export type ShortcutSendOutcome = ShortcutDelivery | { kind: 'unpaired' | 'too-old' | 'bot-gone' }

type BotPlace = { pairedHostId: string; executionHost: ExecutionHostId }

export type ShortcutSendApp = {
  openHome: (send: ShortcutSend) => void
  client: (place: BotPlace) => RpcClient | undefined
}

export function botPlaceOf({ bot }: ShortcutSend): BotPlace | null {
  const executionHost = parseExecutionHostId(bot.executionHostId)?.id
  return executionHost ? { pairedHostId: bot.pairedHostId, executionHost } : null
}

export function listedBotsOf(send: ShortcutSend) {
  return readAllListedHostBots().get(hostBotsKey(send.bot.pairedHostId, send.bot.executionHostId))
}

/** Whether the bot's computer still lists it; null when that computer hasn't been read in time. */
function waitForListing(send: ShortcutSend, signal: AbortSignal): Promise<boolean | null> {
  const read = () => listedBotsOf(send)?.some((bot) => bot.id === send.bot.botId) ?? null
  return new Promise((resolve) => {
    const done = () => {
      unsubscribe()
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve(read())
    }
    const unsubscribe = subscribeHostBots(() => read() !== null && done())
    const timer = setTimeout(done, LISTING_WAIT_MS)
    signal.addEventListener('abort', done)
    if (read() !== null) {
      done()
    }
  })
}

/** One try at a send: checks its computer is paired and still has the bot, then delivers it. */
export async function attemptShortcutSend(
  send: ShortcutSend,
  signal: AbortSignal,
  app: ShortcutSendApp
): Promise<ShortcutSendOutcome> {
  // The saved pairings, not the usable ones: a key the keychain won't give up yet is still paired.
  const paired = await loadStoredHostProfiles().catch(() => null)
  if (!paired || signal.aborted) {
    return { kind: 'waiting' }
  }
  if (!paired.some((host) => host.id === send.bot.pairedHostId)) {
    return { kind: 'unpaired' }
  }
  // After a day a message is likely out of date, and older computers refuse its id.
  if (Date.now() - send.createdAt > AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS) {
    return { kind: 'too-old' }
  }
  const listed = await waitForListing(send, signal)
  if (signal.aborted) {
    return { kind: 'waiting' }
  }
  const place = botPlaceOf(send)
  if (listed === false || !place) {
    return { kind: 'bot-gone' }
  }
  app.openHome(send)
  const client = app.client(place)
  return client ? deliverShortcutSend(client, send, signal) : { kind: 'waiting' }
}
