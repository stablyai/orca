import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import {
  declaresMcpSkills,
  mcpSkillEntryOf,
  record,
  verifiedSkillMarkdown,
  type McpSkillEntry
} from './mcp-skill-entries'
import {
  MCP_MODERN_PROTOCOL_VERSION,
  McpSkillsRequestError,
  McpSkillsUnauthorizedError,
  openMcpSkillsConnection,
  type McpSkillsConnection,
  type McpSkillsServer
} from './mcp-skills-client'

export type McpSkillsListing =
  | { status: 'listed'; skills: readonly McpSkillEntry[] }
  | { status: 'none' }
  | { status: 'unauthorized' }

const JSON_RPC_METHOD_NOT_FOUND = -32601
const LEGACY_HTTP_STATUSES = new Set([400, 404, 405])
const MAX_PAGES = 20
const MAX_SKILLS_PER_SERVER = 512
const MAX_CACHE_ENTRIES = 128
const MAX_CONCURRENT_PROBES = 4
const DEFAULT_TTL_MS = 5 * 60_000
const MIN_TTL_MS = 30_000
const MAX_TTL_MS = 30 * 60_000
const FAILED_TTL_MS = 60_000
const MCP_SKILLS_LIST_TIMEOUT_MS = 45_000
const MCP_SKILL_READ_TIMEOUT_MS = 30_000

type ConnectionOpener = (
  server: McpSkillsServer,
  signal?: AbortSignal
) => Promise<McpSkillsConnection>

function ttlOf(result: unknown): number {
  const ttl = record(result)?.ttlMs
  return typeof ttl === 'number' && Number.isFinite(ttl)
    ? Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, ttl))
    : DEFAULT_TTL_MS
}

async function listSkills(
  connection: McpSkillsConnection,
  signal: AbortSignal
): Promise<{ listing: McpSkillsListing; ttlMs: number }> {
  let discovered: unknown
  try {
    discovered = await connection.request('server/discover', {}, signal)
  } catch (error) {
    // Method-not-found or HTTP 400/404/405 mean a pre-2026-07-28 server; cache until reconnect/toggle.
    if (
      error instanceof McpSkillsRequestError &&
      (error.code === JSON_RPC_METHOD_NOT_FOUND ||
        (error.httpStatus !== null && LEGACY_HTTP_STATUSES.has(error.httpStatus)))
    ) {
      return { listing: { status: 'none' }, ttlMs: Infinity }
    }
    throw error
  }
  const versions = record(discovered)?.supportedVersions
  if (
    !Array.isArray(versions) ||
    !versions.includes(MCP_MODERN_PROTOCOL_VERSION) ||
    !declaresMcpSkills(discovered)
  ) {
    return { listing: { status: 'none' }, ttlMs: Infinity }
  }
  const skills = new Map<string, McpSkillEntry>()
  const seenCursors = new Set<string>()
  let cursor: string | undefined
  let ttlMs = ttlOf(discovered)
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = record(
      await connection.request('skills/list', cursor === undefined ? {} : { cursor }, signal)
    )
    if (typeof result?.ttlMs === 'number') {
      ttlMs = Math.min(ttlMs, ttlOf(result))
    }
    for (const value of Array.isArray(result?.skills) ? result.skills : []) {
      const entry = mcpSkillEntryOf(value)
      if (entry && !skills.has(entry.uri) && skills.size < MAX_SKILLS_PER_SERVER) {
        skills.set(entry.uri, entry)
      }
    }
    const nextCursor = result?.nextCursor
    if (
      typeof nextCursor !== 'string' ||
      nextCursor.length === 0 ||
      seenCursors.has(nextCursor) ||
      skills.size >= MAX_SKILLS_PER_SERVER
    ) {
      break
    }
    seenCursors.add(nextCursor)
    cursor = nextCursor
  }
  return { listing: { status: 'listed', skills: [...skills.values()] }, ttlMs }
}

function timeoutSignal(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

async function withConnection<T>(
  server: McpSkillsServer,
  signal: AbortSignal,
  run: (connection: McpSkillsConnection) => Promise<T>,
  open: ConnectionOpener
): Promise<T> {
  const connection = await open(server, signal)
  try {
    return await run(connection)
  } finally {
    connection.close()
  }
}

export async function readMcpSkillMarkdown(
  server: McpSkillsServer,
  entry: McpSkillEntry,
  signal?: AbortSignal,
  open: ConnectionOpener = openMcpSkillsConnection
): Promise<string> {
  const limited = timeoutSignal(signal, MCP_SKILL_READ_TIMEOUT_MS)
  const result = record(
    await withConnection(
      server,
      limited,
      (connection) => connection.request('resources/read', { uri: entry.uri }, limited),
      open
    )
  )
  const content = (Array.isArray(result?.contents) ? result.contents : [])
    .map(record)
    .find((item) => item?.uri === entry.uri)
  const bytes =
    typeof content?.text === 'string'
      ? Buffer.from(content.text, 'utf8')
      : typeof content?.blob === 'string'
        ? Buffer.from(content.blob, 'base64')
        : null
  if (!bytes) {
    throw new McpSkillsRequestError(null, 'the server returned no SKILL.md')
  }
  return verifiedSkillMarkdown(entry, bytes)
}

type Cached = {
  serverName: string
  expiresAt: number
  listing?: McpSkillsListing
  pending?: Promise<McpSkillsListing>
}

export class McpSkillsListings {
  private readonly cached = new Map<string, Cached>()
  private activeProbes = 0
  private readonly probeQueue: (() => void)[] = []

  constructor(
    private readonly open: ConnectionOpener = openMcpSkillsConnection,
    private readonly now: () => number = Date.now
  ) {}

  invalidateServer(serverName: string): void {
    for (const [key, entry] of this.cached) {
      if (entry.serverName === serverName) {
        this.cached.delete(key)
      }
    }
  }

  private async runProbe<T>(task: () => Promise<T>): Promise<T> {
    if (this.activeProbes >= MAX_CONCURRENT_PROBES) {
      await new Promise<void>((resolve) => this.probeQueue.push(resolve))
    }
    this.activeProbes += 1
    try {
      return await task()
    } finally {
      this.activeProbes -= 1
      this.probeQueue.shift()?.()
    }
  }

  private writeCache(key: string, value: Cached): void {
    const now = this.now()
    for (const [k, entry] of this.cached) {
      if (!entry.pending && entry.expiresAt <= now) {
        this.cached.delete(k)
      }
    }
    this.cached.delete(key)
    while (this.cached.size >= MAX_CACHE_ENTRIES) {
      this.cached.delete(this.cached.keys().next().value!)
    }
    this.cached.set(key, value)
  }

  list(server: McpSkillsServer): Promise<McpSkillsListing> {
    const key = serverKey(server)
    const cached = this.cached.get(key)
    if (cached?.pending) {
      return cached.pending
    }
    if (cached?.listing && cached.expiresAt > this.now()) {
      return Promise.resolve(cached.listing)
    }
    const entry: Cached = {
      serverName: server.name,
      expiresAt: 0,
      ...(cached?.listing ? { listing: cached.listing } : {})
    }
    entry.pending = this.runProbe(() => {
      const signal = timeoutSignal(undefined, MCP_SKILLS_LIST_TIMEOUT_MS)
      return withConnection(server, signal, (conn) => listSkills(conn, signal), this.open)
    })
      .catch((error: unknown) => {
        if (error instanceof McpSkillsUnauthorizedError) {
          return { listing: { status: 'unauthorized' as const }, ttlMs: FAILED_TTL_MS }
        }
        const reason = error instanceof Error ? error.message : String(error)
        console.warn(`[mcp-skills] ${server.name}: skills could not be listed (${reason})`)
        const timedOut = error instanceof DOMException && error.name === 'TimeoutError'
        // Never respawn a failed/timed-out stdio server on a timer; re-probe only on invalidateServer.
        const ttlMs =
          server.transport === 'stdio' ? Infinity : timedOut ? DEFAULT_TTL_MS : FAILED_TTL_MS
        return { listing: cached?.listing ?? { status: 'none' as const }, ttlMs }
      })
      .then(({ listing, ttlMs }) => {
        if (this.cached.get(key) === entry) {
          this.writeCache(key, {
            serverName: server.name,
            listing,
            expiresAt: this.now() + ttlMs
          })
        }
        return listing
      })
    this.writeCache(key, entry)
    return entry.pending
  }
}

function serverKey(server: McpSkillsServer): string {
  const parts =
    server.transport === 'stdio'
      ? [
          server.name,
          server.command,
          server.args,
          server.env,
          ...(!isAbsolute(server.command) && /[\\/]/.test(server.command) ? [server.cwd] : [])
        ]
      : [server.name, server.url, server.headers]
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export const mcpSkillsListings = new McpSkillsListings()
