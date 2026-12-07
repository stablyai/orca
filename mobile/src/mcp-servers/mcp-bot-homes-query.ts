import { hostBotsKey, readHostBots } from '../bots/host-bots-read'
import type { NO_HOST_LIST_INPUT } from '../host-screen/catalog/host-list-queries'
import { defineHostQuery } from '../query/host-query'

// A bot's sessions read only "later" (session-mcp-launch.ts), so its home leaves the Workspaces list.
export const mcpBotHomesQuery = defineHostQuery<typeof NO_HOST_LIST_INPUT, string[]>({
  family: 'mcpServers.botHomes',
  fetch: async (client, _target, _input, _previous, { hostId }) => {
    const read = await readHostBots(client, hostBotsKey(hostId))
    // A failed read must not pass for "no bot homes": that would re-list the homes as selectable.
    if (read.kind === 'unreadable') {
      throw new Error('the host did not list its bots')
    }
    return read.kind === 'bots' ? read.bots.map((bot) => bot.folderWorkspaceId) : []
  },
  staleTime: 60_000,
  gcTime: 5 * 60_000,
  signal: { events: ['botsChanged'] }
})
