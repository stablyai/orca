import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import type { Bot } from '../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export const PAIRED_HOST: ExecutionHostId = 'runtime:env-1'

// A paused copy kept here and the moved bot on the paired server share its id and home id.
export const localBackupBot = makeTestBot({
  id: 'bot',
  name: 'Bot | Local Backup',
  folderWorkspaceId: 'home'
})
export const movedBot = stampBotHost(
  PAIRED_HOST,
  makeTestBot({ id: 'bot', name: 'Bot', folderWorkspaceId: 'home' })
)

const FLAGS = { threadReplies: false, webhooks: false }

/** Lists the local backup on this app and `pairedBots` on the paired host. */
export function listTwinBots(pairedBots: readonly Bot[]): void {
  setBotHostListing({
    hosts: [
      { hostId: 'local', state: 'live' },
      { hostId: PAIRED_HOST, state: 'live' }
    ],
    updateNeeded: []
  })
  publishBots([localBackupBot], FLAGS, 'local')
  publishBots(pairedBots, FLAGS, PAIRED_HOST)
}

export function clearBotHostListing(): void {
  setBotHostListing({ hosts: [], updateNeeded: [] })
}
