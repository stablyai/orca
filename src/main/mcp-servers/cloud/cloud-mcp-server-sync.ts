// On an Orca Cloud workspace's orcad: keeps the host's MCP list in step with the run's Orca Cloud servers
// (cloud-mcp-list.ts), as entries marked `orcaCloud`, so every agent there gets them through Orca's own
// launch path. Orca Cloud owns the address, headers and agents of a marked entry; the host's workspace
// switches on it stay. A sync that changes nothing writes nothing.
import { createHash, randomUUID } from 'node:crypto'
import { freeBotToolName } from '../../../shared/bot-tools'
import { changeHostEntries, readHostEntries, type HostEntry } from '../mcp-host-list'
import { mcpHostListFolder } from '../mcp-host-list-folder'
import { cloudMcpToolServer, type CloudMcpServer } from './cloud-mcp-list'
import { cloudMarkOf, type CloudMark } from './cloud-mcp-server-mark'

/**
 * What Orca Cloud decides for an entry, as a digest: a changed one is replaced, an unchanged one left as
 * stored (its headers already in Orca's private store, so the list file never names them).
 */
function definitionOf(server: CloudMcpServer): string {
  const definition =
    server.transport === 'http'
      ? { url: server.url, headers: server.headers }
      : { command: server.command, args: server.args }
  return createHash('sha256').update(JSON.stringify(definition)).digest('hex')
}

function nextEntries(
  entries: readonly HostEntry[],
  servers: readonly CloudMcpServer[]
): HostEntry[] {
  const wanted = new Map(servers.map((server) => [server.id, server]))
  const present = new Set<string>()
  const kept = entries.flatMap((entry): HostEntry[] => {
    const mark = cloudMarkOf(entry.extras)
    if (!mark) {
      return [entry]
    }
    const server = wanted.get(mark.id)
    if (!server || present.has(mark.id)) {
      return []
    }
    const definition = definitionOf(server)
    const tool =
      mark.definition === definition ? entry.server : cloudMcpToolServer(server, entry.server.name)
    if (!tool) {
      return []
    }
    present.add(mark.id)
    const orcaCloud: CloudMark = { id: server.id, definition, owner: server.owner }
    return [
      {
        ...entry,
        server: tool,
        extras: { ...entry.extras, agentsOff: server.agentsOff, orcaCloud }
      }
    ]
  })
  const taken = new Set(kept.map((entry) => entry.server.name))
  const added = servers.flatMap((server): HostEntry[] => {
    if (present.has(server.id)) {
      return []
    }
    const name = freeBotToolName(server.name, taken)
    const tool = cloudMcpToolServer(server, name)
    if (!tool) {
      return []
    }
    taken.add(name)
    const id = randomUUID()
    const orcaCloud: CloudMark = {
      id: server.id,
      definition: definitionOf(server),
      owner: server.owner
    }
    return [{ server: tool, extras: { id, agentsOff: server.agentsOff, orcaCloud }, id }]
  })
  return [...kept, ...added]
}

const sameEntries = (a: readonly HostEntry[], b: readonly HostEntry[]): boolean =>
  a.length === b.length &&
  a.every(
    (entry, index) =>
      JSON.stringify([entry.server, entry.extras]) ===
      JSON.stringify([b[index].server, b[index].extras])
  )

class Unchanged extends Error {}

/** Makes the host's Orca Cloud entries match `servers`; true when it wrote. */
export async function syncCloudMcpServers(
  servers: readonly CloudMcpServer[],
  folder = mcpHostListFolder()
): Promise<boolean> {
  const { entries } = await readHostEntries(folder)
  if (sameEntries(entries, nextEntries(entries, servers))) {
    return false
  }
  try {
    await changeHostEntries(folder, (current) => {
      const next = nextEntries(current, servers)
      if (sameEntries(current, next)) {
        throw new Unchanged()
      }
      return next
    })
  } catch (error) {
    if (error instanceof Unchanged) {
      return false
    }
    throw error
  }
  return true
}
