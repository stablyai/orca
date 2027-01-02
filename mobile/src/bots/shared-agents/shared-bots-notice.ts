// The desktop's card about levels as a line: seen once, here or there, and never by who owns such a bot.
import { createContext, useEffect, useState } from 'react'
import { z } from 'zod'
import { viewerLevelsNews } from '#shared/bots/sharing/bot-team-shares'
import { createStoredPreference } from '../../storage/create-stored-preference'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useAllListedHostBots } from '../core/host-bot-store'
import type { PhoneBot } from '../core/host-bots-operations'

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
const seen = createStoredPreference<boolean>({
  key: 'orca:sharedBotsNoticeSeen',
  initial: true,
  decode: (raw) => typeof raw === 'string',
  encode: () => '1',
  saveFailedMessage: '[bots] could not save that the line about levels was closed'
})

/** Closes the line; null while there is none to show. */
export const SharedBotsNoticeContext = createContext<(() => void) | null>(null)

export function useSharedBotsNotice(
  bot: PhoneBot | null,
  client: RpcClient | null
): (() => void) | null {
  // A page reads the app's copy, which takes its write only a moment later, or never in an older app.
  const [closedHere, setClosedHere] = useState(false)
  const closed = seen.useValue() || closedHere
  const about = !closed && bot?.shareViewer?.levelsNews === 'new'
  const listed = [...useAllListedHostBots(about).values()].flat()
  const closedElsewhere = listed.some((other) => other.shareViewer?.levelsNews === 'seen')
  // That bot may be gone later, so this phone keeps it.
  useEffect(() => {
    if (closedElsewhere) {
      seen.setValue(true)
    }
  }, [closedElsewhere])
  const owns = listed.some((other) => !other.shareViewer && viewerLevelsNews(other) !== undefined)
  if (!about || closedElsewhere || owns || !client) {
    return null
  }
  return () => {
    setClosedHere(true)
    seen.setValue(true)
    void levelsSeen.request(client, { botId: bot.id }).catch(() => {})
  }
}
