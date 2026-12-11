// The Orca Cloud MCP servers a cloud workspace's run gets, as the control plane hands them to the VM: the
// session env's ORCA_CLOUD_MCP_SERVERS, which orca-sandbox-env keeps beside the env file on tmpfs. Addresses,
// commands and one placeholder per header: never a value (the egress proxy swaps each placeholder for the
// stored value on that server's host only), so nothing here is a secret.
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { BotToolServerSchema, type BotToolServer } from '../../../shared/bot-tools'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

/** Where orca-sandbox-env writes the list (beside session.env, see session-env-names.ts). */
export function cloudMcpListPath(uid: number): string {
  return `/dev/shm/orca-env-${uid}/mcp-servers.json`
}

// A function, not a top-level object of schemas: nothing is built until a list is parsed.
const common = () => ({
  id: z.string().regex(/^mcp_[0-9a-f]{20}$/),
  name: z.string().min(1).max(64),
  owner: z.enum(['org', 'you']),
  agentsOff: z.array(z.string().max(64)).max(32).catch([]),
  // A reason the run can't use it here (no egress swap, a sign-in Cloud doesn't hold yet).
  skip: z.string().max(64).optional()
})

const CloudMcpServerSchema = lazyZodSchema(() =>
  z.union([
    z.object({
      ...common(),
      transport: z.literal('http'),
      url: z.string().max(2048),
      headers: z.record(z.string(), z.string().max(512)).catch({})
    }),
    z.object({
      ...common(),
      transport: z.literal('command'),
      command: z.string().min(1).max(512),
      args: z.array(z.string().max(1024)).max(64),
      envNames: z.array(z.string().max(128)).max(50).catch([])
    })
  ])
)
export type CloudMcpServer = z.infer<typeof CloudMcpServerSchema>

const CloudMcpListSchema = lazyZodSchema(() =>
  z.object({ version: z.literal(1), servers: z.array(z.unknown()).max(200) })
)

/** The usable servers in the file's text; an unreadable list or entry is dropped, never half-applied. */
export function parseCloudMcpList(text: string | null): CloudMcpServer[] {
  if (text === null) {
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  const list = CloudMcpListSchema.safeParse(parsed).data
  if (!list) {
    return []
  }
  return list.servers.flatMap((entry) => {
    const server = CloudMcpServerSchema.safeParse(entry).data
    return server && !server.skip ? [server] : []
  })
}

/** The host-list server for a Cloud server; null when its address or command doesn't fit the list. */
export function cloudMcpToolServer(server: CloudMcpServer, name: string): BotToolServer | null {
  const candidate =
    server.transport === 'http'
      ? {
          name,
          url: server.url,
          ...(Object.keys(server.headers).length > 0 ? { headers: server.headers } : {})
        }
      : // The variables it needs (envNames) are the project's, already in the session env the agent
        // and its servers inherit: nothing to set here.
        { name, command: server.command, args: server.args }
  return BotToolServerSchema.safeParse(candidate).data ?? null
}

/**
 * The names of the run's Orca Cloud servers on this VM (empty anywhere else). The desktop's older MCP copy
 * (agentConfig.syncMcpServers) leaves these to Orca Cloud, so an agent never has two of one name.
 */
export async function readCloudMcpServerNames(uid = process.getuid?.()): Promise<Set<string>> {
  if (uid === undefined) {
    return new Set()
  }
  const text = await readFile(cloudMcpListPath(uid), 'utf8').catch(() => null)
  return new Set(parseCloudMcpList(text).map((server) => server.name))
}
