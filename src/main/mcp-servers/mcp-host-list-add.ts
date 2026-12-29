// Adding servers to a host's MCP server list: a paste of many is one write and one read back.
import { randomUUID } from 'node:crypto'
import { BotToolAddressError } from '#shared/bot-tool-sign-in'
import { freeBotToolName, type BotToolServer } from '../../shared/bot-tools'
import type { McpServer, McpServerWorkspaces } from '../../shared/mcp-servers/mcp-servers'
import { errorMessage } from '../../shared/errors/error-message'
import { classifyAddedBotTool } from '../bots/tool-oauth/bot-tool-owned-sign-in'
import {
  changeHostEntries,
  nameTaken,
  readHostEntries,
  storedViews,
  type HostEntry
} from './mcp-host-list'
import { mcpHostListFolder } from './mcp-host-list-folder'

/** Refuses names the list already has, or that `given` repeats. */
export async function assertMcpServerNamesFree(
  given: readonly BotToolServer[],
  folder = mcpHostListFolder()
): Promise<void> {
  const taken = new Set((await readHostEntries(folder)).entries.map((entry) => entry.server.name))
  for (const server of given) {
    if (taken.has(server.name)) {
      throw nameTaken(server.name)
    }
    taken.add(server.name)
  }
}

/**
 * Adds each of `given` atomically in one write, as a server Orca signs in to when its address asks
 * for a sign-in. A name from a paste that's taken gets a free one (`linear-2`); a name the user
 * gave is refused before any network probe.
 */
export async function addMcpServers(
  given: readonly BotToolServer[],
  {
    nameGiven,
    signal,
    workspaces,
    agentsOff = []
  }: {
    nameGiven: boolean
    signal?: AbortSignal
    workspaces?: McpServerWorkspaces
    agentsOff?: readonly string[]
  },
  folder = mcpHostListFolder()
): Promise<McpServer[]> {
  signal?.throwIfAborted()
  if (nameGiven && given.length > 0) {
    await assertMcpServerNamesFree(given, folder)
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
      if (error instanceof BotToolAddressError) {
        throw new BotToolAddressError(
          { ...error.data.toolAddress, server: server.name },
          { cause: error }
        )
      }
      const message = errorMessage(error)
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
        signal?.throwIfAborted()
        const taken = new Set(entries.map((entry) => entry.server.name))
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
