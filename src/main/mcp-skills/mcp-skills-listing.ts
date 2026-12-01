// Listing and loading Skills-over-MCP skills, and the listings every chat shares: a server's list is
// asked again only once the TTL it gave runs out, so opening `/` doesn't start its process each time.
import { createHash } from 'node:crypto'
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
} from './mcp-skills-connection'

/** What a server offers: skills, none (an older protocol or no extension), or a sign-in Orca lacks. */
export type McpSkillsListing =
  | { status: 'listed'; skills: readonly McpSkillEntry[] }
  | { status: 'none' }
  | { status: 'unauthorized' }

const JSON_RPC_INTERNAL_ERROR = -32603
const MAX_PAGES = 20
const MAX_SKILLS_PER_SERVER = 512
const DEFAULT_TTL_MS = 5 * 60_000
const MIN_TTL_MS = 30_000
const MAX_TTL_MS = 30 * 60_000
/** A server that failed to answer is left alone this long, so `/` can't spawn it in a loop. */
const FAILED_TTL_MS = 60_000
/** `npx` may fetch the package on its first run. */
export const MCP_SKILLS_LIST_TIMEOUT_MS = 45_000
export const MCP_SKILL_READ_TIMEOUT_MS = 30_000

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
    // A JSON-RPC error to `server/discover` means a server older than the protocol skills need,
    // which won't grow one soon; older servers answer an unknown method with various codes. An
    // internal error or no answer at all may pass, so those are failures.
    if (
      error instanceof McpSkillsRequestError &&
      error.code !== null &&
      error.code !== JSON_RPC_INTERNAL_ERROR
    ) {
      return { listing: { status: 'none' }, ttlMs: MAX_TTL_MS }
    }
    throw error
  }
  const versions = record(discovered)?.supportedVersions
  if (
    !Array.isArray(versions) ||
    !versions.includes(MCP_MODERN_PROTOCOL_VERSION) ||
    !declaresMcpSkills(discovered)
  ) {
    return { listing: { status: 'none' }, ttlMs: ttlOf(discovered) }
  }
  const skills = new Map<string, McpSkillEntry>()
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
      // Two of one server's skills can't share a `/server:skill` token; the first listed keeps it.
      if (entry && !skills.has(entry.name) && skills.size < MAX_SKILLS_PER_SERVER) {
        skills.set(entry.name, entry)
      }
    }
    if (typeof result?.nextCursor !== 'string' || skills.size >= MAX_SKILLS_PER_SERVER) {
      break
    }
    cursor = result.nextCursor
  }
  return { listing: { status: 'listed', skills: [...skills.values()] }, ttlMs }
}

function timeoutSignal(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

async function withConnection<T>(
  server: McpSkillsServer,
  run: (connection: McpSkillsConnection) => Promise<T>,
  open: (server: McpSkillsServer) => Promise<McpSkillsConnection>
): Promise<T> {
  const connection = await open(server)
  try {
    return await run(connection)
  } finally {
    connection.close()
  }
}

/** The SKILL.md of `entry`, read from the server that listed it and checked against its manifest. */
export async function readMcpSkillMarkdown(
  server: McpSkillsServer,
  entry: McpSkillEntry,
  signal?: AbortSignal,
  open: (server: McpSkillsServer) => Promise<McpSkillsConnection> = openMcpSkillsConnection
): Promise<string> {
  const limited = timeoutSignal(signal, MCP_SKILL_READ_TIMEOUT_MS)
  const result = record(
    await withConnection(
      server,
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

type Cached = { expiresAt: number; listing?: McpSkillsListing; pending?: Promise<McpSkillsListing> }

/** Listings by server definition; a changed command, env, URL or header is another server. */
export class McpSkillsListings {
  private readonly cached = new Map<string, Cached>()

  constructor(
    private readonly open: (
      server: McpSkillsServer
    ) => Promise<McpSkillsConnection> = openMcpSkillsConnection,
    private readonly now: () => number = Date.now
  ) {}

  /** The listing still fresh for `server`, without asking it. */
  peek(server: McpSkillsServer): McpSkillsListing | undefined {
    const cached = this.cached.get(serverKey(server))
    return cached && cached.expiresAt > this.now() ? cached.listing : undefined
  }

  /** The fresh listing, asking the server when there is none; never rejects. */
  list(server: McpSkillsServer): Promise<McpSkillsListing> {
    const key = serverKey(server)
    const cached = this.cached.get(key)
    if (cached?.pending) {
      return cached.pending
    }
    if (cached?.listing && cached.expiresAt > this.now()) {
      return Promise.resolve(cached.listing)
    }
    const entry: Cached = { expiresAt: 0, ...(cached?.listing ? { listing: cached.listing } : {}) }
    entry.pending = withConnection(
      server,
      (connection) => listSkills(connection, timeoutSignal(undefined, MCP_SKILLS_LIST_TIMEOUT_MS)),
      this.open
    )
      .catch((error: unknown) => {
        if (error instanceof McpSkillsUnauthorizedError) {
          return { listing: { status: 'unauthorized' as const }, ttlMs: FAILED_TTL_MS }
        }
        const reason = error instanceof Error ? error.message : String(error)
        console.warn(`[mcp-skills] ${server.name}: skills could not be listed (${reason})`)
        // One failed start or request keeps what the server listed last. A server that never
        // answers in time is asked less often, so `/` doesn't keep a stuck copy running.
        const timedOut = error instanceof DOMException && error.name === 'TimeoutError'
        return {
          listing: cached?.listing ?? { status: 'none' as const },
          ttlMs: timedOut ? DEFAULT_TTL_MS : FAILED_TTL_MS
        }
      })
      .then(({ listing, ttlMs }) => {
        this.cached.set(key, { listing, expiresAt: this.now() + ttlMs })
        return listing
      })
    this.cached.set(key, entry)
    return entry.pending
  }
}

function serverKey(server: McpSkillsServer): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        server.transport === 'stdio'
          ? [server.name, server.command, server.args, server.env, server.cwd]
          : [server.name, server.url, server.headers]
      )
    )
    .digest('hex')
}

export const mcpSkillsListings = new McpSkillsListings()
