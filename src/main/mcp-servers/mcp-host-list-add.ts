// Adding servers to a host's MCP server list: a paste of many is one write and one read back.
import { randomUUID } from 'node:crypto'
import { freeBotToolName, type BotToolServer } from '../../shared/bot-tools'
import type { McpServer, McpServerWorkspaces } from '../../shared/mcp-servers/mcp-servers'
import { classifyAddedBotTool } from '../bots/tool-oauth/bot-tool-owned-sign-in'
import {
  changeHostEntries,
  nameTaken,
  readHostEntries,
  storedViews,
  type HostEntry
} from './mcp-host-list'
import { assertNotFromPlugin } from './mcp-plugin-server-mark'
import { mcpServerSettingsOf } from './mcp-host-list-launch'
import { mcpHostListFolder } from './mcp-host-list-folder'

/**
 * Adds each of `given` atomically in one write, as a server Orca signs in to when its address asks
 * for a sign-in. A name from a paste that's taken gets a free one (`linear-2`); a name the user
 * gave is refused before any network probe.
 */
export async function addMcpServers(
  given: readonly BotToolServer[],
  {
    accountOf,
    nameGiven,
    signal,
    workspaces,
    agentsOff = []
  }: {
    accountOf?: string
    nameGiven: boolean
    signal?: AbortSignal
    workspaces?: McpServerWorkspaces
    agentsOff?: readonly string[]
  },
  folder = mcpHostListFolder()
): Promise<McpServer[]> {
  signal?.throwIfAborted()
  if (nameGiven && given.length > 0) {
    const taken = new Set((await readHostEntries(folder)).entries.map((entry) => entry.server.name))
    for (const server of given) {
      if (taken.has(server.name)) {
        throw nameTaken(server.name)
      }
      taken.add(server.name)
    }
  }
  const sorted: Awaited<ReturnType<typeof classifyAddedBotTool>>[] = []
  for (const server of given) {
    signal?.throwIfAborted()
    try {
      sorted.push(await classifyAddedBotTool(server, signal))
    } catch (error) {
      if (signal?.aborted || given.length === 1) {
        throw error
      }
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`${server.name}: ${message}`, { cause: error })
    }
  }
  signal?.throwIfAborted()
  const ids = sorted.map(() => randomUUID())
  if (sorted.length > 0) {
    const extras = {
      ...(workspaces ? { workspaces } : {}),
      ...(agentsOff.length > 0 ? { agentsOff: [...new Set(agentsOff)] } : {})
    }
    await changeHostEntries(
      folder,
      (entries) => {
        const taken = new Set(entries.map((entry) => entry.server.name))
        if (accountOf) {
          const source = entries.find((entry) => entry.id === accountOf)
          const account = sorted[0]?.server
          if (
            !source ||
            !('url' in source.server) ||
            sorted.length !== 1 ||
            !account ||
            !('url' in account) ||
            account.url !== source.server.url
          ) {
            throw new Error('Accounts must use the same MCP server URL.')
          }
          assertNotFromPlugin(source.extras)
          if (taken.has(account.name)) {
            throw nameTaken(account.name)
          }
          const accountGroup = source.extras.accountGroup ?? randomUUID()
          const { agentsOff } = mcpServerSettingsOf(source.extras)
          const id = ids[0]!
          return [
            ...entries.map((entry) =>
              entry === source ? { ...entry, extras: { ...entry.extras, accountGroup } } : entry
            ),
            {
              server: account,
              id,
              extras: { id, accountGroup, agentsOff, workspaces: { later: false, on: [], off: [] } }
            }
          ]
        }
        const added = sorted.map(({ server }, i): HostEntry => {
          if (nameGiven && taken.has(server.name)) {
            throw nameTaken(server.name)
          }
          const name = freeBotToolName(server.name, taken)
          taken.add(name)
          return { server: { ...server, name }, extras: { ...extras, id: ids[i] }, id: ids[i]! }
        })
        return [...entries, ...added]
      },
      { credentials: new Map(sorted.flatMap(({ signIn }) => [...(signIn ?? [])])) }
    )
  }
  return storedViews(folder, ids)
}
