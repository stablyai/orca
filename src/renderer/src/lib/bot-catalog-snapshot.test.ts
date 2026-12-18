// @orca-isolated-worker: the catalog and kept host lists persist across tests in the same worker.
import { expect, it } from 'vitest'
import { makeTestBot } from '../../../shared/bots/bot.test-fixture'
import { keepBotHostList } from './bot-host-kept-lists'
import {
  markBotsListFailed,
  publishBots,
  readBotHostListed,
  readBotHostListFailed,
  readHostBots,
  setBotHostListing,
  subscribeToBotChanges
} from './bot-catalog-snapshot'

it('preserves a kept list through a failed first refresh until a fresh answer replaces it', () => {
  const hostId = 'runtime:kept-refresh'
  keepBotHostList(hostId, { bots: [makeTestBot({ id: 'cached' })] })
  setBotHostListing({ hosts: [{ hostId, state: 'live' }], updateNeeded: [] })
  const snapshot = () => ({
    failed: readBotHostListFailed(hostId),
    listed: readBotHostListed(hostId),
    ids: readHostBots(hostId).map((bot) => bot.id)
  })
  const states = [snapshot()]
  const unsubscribe = subscribeToBotChanges(() => states.push(snapshot()))
  try {
    markBotsListFailed(hostId)
    markBotsListFailed(hostId)
    publishBots([], { threadReplies: false, webhooks: undefined }, hostId)
    markBotsListFailed(hostId)
  } finally {
    unsubscribe()
  }
  expect(states).toEqual([
    { failed: false, listed: false, ids: ['cached'] },
    { failed: true, listed: false, ids: ['cached'] },
    { failed: false, listed: true, ids: [] }
  ])
})
