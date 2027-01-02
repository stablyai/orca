// The phone's one-time line about levels, for a Member who had a shared bot before them. As the
// desktop's card: kept here and with each bot, and none for who owns such a bot.
import { createContext, useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { z } from 'zod'
import { botLevelsNews } from '#shared/bots/sharing/bot-team-shares'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useAllListedHostBots } from '../core/host-bot-store'
import type { PhoneBot } from '../core/host-bots-operations'

const STORAGE_KEY = 'orca.bots.sharedBotsNoticeSeen'

const levelsSeen = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.teamShares.levelsSeen',
    method: 'bots.teamShares.levelsSeen',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-levels-seen', z.unknown())
  })
)

// Until it is read, nothing shows.
let seen = true
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

function setSeen(next: boolean): void {
  seen = next
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  loading ??= AsyncStorage.getItem(STORAGE_KEY)
    .then((saved) => setSeen(saved !== null))
    .catch(() => {})
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Closes the line; null while there is none to show. */
export const SharedBotsNoticeContext = createContext<(() => void) | null>(null)

export function useSharedBotsNotice(
  bot: PhoneBot | null,
  client: RpcClient | null
): (() => void) | null {
  const closed = useSyncExternalStore(
    subscribe,
    () => seen,
    () => true
  )
  const about = !closed && bot?.shareViewer?.levelsNews === 'new'
  const listed = [...useAllListedHostBots(about).values()].flat()
  const elsewhere = listed.some(({ shareViewer, shares }) =>
    shareViewer ? shareViewer.levelsNews === 'seen' : botLevelsNews(shares) !== undefined
  )
  if (!about || elsewhere || !client) {
    return null
  }
  return () => {
    setSeen(true)
    void AsyncStorage.setItem(STORAGE_KEY, '1').catch(() => {})
    void levelsSeen.request(client, { botId: bot.id }).catch(() => {})
  }
}
