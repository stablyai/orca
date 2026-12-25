// Who may use Orca's relay in this run, and where each tool sits on it. A bot's token reaches its
// home's tools under /bot-tools; the host's token, shared by every non-bot session, reaches the host
// MCP list's under /mcp-servers, and its command servers Orca runs once under /mcp-processes. A bot
// that takes the host list reaches all of them with its own token. Each owner also has an identity
// key, which names it to Orca's CLI and opens no tool, so the commands its agent runs never hold a
// key to the relay.
import { createHash, randomBytes } from 'node:crypto'
import { resolve } from 'node:path'

/** The folders a token reaches: its bot's home, and the host's MCP server list when it may use it. */
export type RelayFolders = { bot?: string; host?: string }

/**
 * Whom a token was granted to: a bot, or every other session (`MCP_HOST_LIST_RELAY_OWNER`).
 * `hostOnly`: a bot's key for `orca mcp connect`, which never reaches the bot's own tools.
 */
export type RelayGrant = { owner: string; folders: RelayFolders; hostOnly?: true }

/** An owner's relay key and its identity key. */
export type RelayKeys = { token: string; identity: string }

/** The one owner every non-bot session's grant is under; it never names a bot (bot ids are UUIDs). */
export const MCP_HOST_LIST_RELAY_OWNER = 'mcp-host-list'

const PATH = /^\/(bot-tools|mcp-servers|mcp-processes)\/([A-Za-z0-9_-]{8,64})\/mcp(\?.*)?$/
const NORMALIZE_QUERY = '?normalize=array-items'

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex')
const newToken = (): string => randomBytes(32).toString('base64url')
const hostReach = (folders: RelayFolders): RelayFolders =>
  folders.host ? { host: folders.host } : {}

/** A tool's relay address. */
export function relayToolUrl(
  origin: string,
  scope: keyof RelayFolders,
  credentialId: string,
  normalizeForAntigravity = false
): string {
  return `${origin}/${scope === 'bot' ? 'bot-tools' : 'mcp-servers'}/${credentialId}/mcp${normalizeForAntigravity ? NORMALIZE_QUERY : ''}`
}

/** A host list command server's address: Orca runs it once on the host for every session. */
export function relayProcessUrl(
  origin: string,
  serverId: string,
  normalizeForAntigravity = false
): string {
  return `${origin}/mcp-processes/${serverId}/mcp${normalizeForAntigravity ? NORMALIZE_QUERY : ''}`
}

/** What a request path names; null for any other path. */
export type RelayToolPath =
  /** A tool whose saved values Orca adds, by its credential id, in its grant's folder. */
  | {
      scope: keyof RelayFolders
      credentialId: string
      process?: undefined
      normalizeForAntigravity: boolean
    }
  /** A command server in the host's list that Orca runs once, by its id. */
  | { scope: 'host'; process: string; credentialId?: undefined; normalizeForAntigravity: boolean }

export function relayToolPath(path: string): RelayToolPath | null {
  const match = PATH.exec(path)
  if (!match) {
    return null
  }
  const normalizeForAntigravity =
    match[3] !== undefined &&
    new URLSearchParams(match[3].slice(1)).get('normalize') === 'array-items'
  if (match[1] === 'mcp-processes') {
    return { scope: 'host', process: match[2]!, normalizeForAntigravity }
  }
  return {
    scope: match[1] === 'mcp-servers' ? 'host' : 'bot',
    credentialId: match[2]!,
    normalizeForAntigravity
  }
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * A server's headers as part of what the server is: a relay address's authorization is the run's
 * key, whether named outright or by its variable, so it is left out.
 */
export function headersBesideRelayKey(
  url: string,
  headers: Readonly<Record<string, string>> | undefined
): Readonly<Record<string, string>> | undefined {
  let relayAddress = false
  try {
    const parsed = new URL(url)
    relayAddress =
      parsed.protocol === 'http:' &&
      LOOPBACK_HOSTS.has(parsed.hostname) &&
      relayToolPath(`${parsed.pathname}${parsed.search}`) !== null
  } catch {
    return headers
  }
  if (!relayAddress || !headers) {
    return headers
  }
  const { authorization: _key, ...rest } = headers
  return rest
}

const VERIFIED_HOST_FOLDERS = new WeakSet<RelayFolders>()

/** Marks `folders` as verified against the current host config so `adopt` may keep its `host` reach. */
export function verifiedRelayFolders(folders: RelayFolders): RelayFolders {
  VERIFIED_HOST_FOLDERS.add(folders)
  return folders
}

const resolvedFolders = (folders: RelayFolders): RelayFolders => ({
  ...(folders.bot ? { bot: resolve(folders.bot) } : {}),
  ...(folders.host ? { host: resolve(folders.host) } : {})
})

/**
 * One token per owner for this run of Orca; only a hash of it is kept as the grant's key. Agents a
 * daemon kept from an earlier run carry that run's token, which the daemon hands back (`adopt`).
 */
export class RelayGrants {
  private readonly grants = new Map<string, RelayGrant>()
  private readonly tokens = new Map<string, string>()
  private readonly hostTokens = new Map<string, string>()
  /** Each owner's token hashes, kept agents' included. */
  private readonly hashesOf = new Map<string, Set<string>>()
  /** Each owner's identity key, the one this run's launches hand out. */
  private readonly identities = new Map<string, string>()
  /** Whom each identity key names, kept agents' included, by its hash. */
  private readonly identityOwners = new Map<string, string>()
  /** The identity key handed out with each relay key, both by hash. */
  private readonly identityOfToken = new Map<string, string>()
  /** Bots being deleted, or deleted, this run, which get no key; a failed deletion lifts it. */
  private readonly deletedOwners = new Set<string>()
  /** Every relay key a revoke ended this run, by hash: a daemon start never hands one back. */
  private readonly revokedHashes = new Set<string>()
  /** Per-owner host MCP revocation state and monotonic generation to guard async grants. */
  private readonly hostRevocation = new Map<string, { gen: number; active: boolean }>()

  /** Monotonic host-MCP revocation generation for `owner`. */
  hostRevocationGeneration(owner: string): number {
    return this.hostRevocation.get(owner)?.gen ?? 0
  }

  /** True while `owner` has an active host-MCP revocation not yet superseded by a fresh host grant. */
  isHostRevoked(owner: string): boolean {
    return this.hostRevocation.get(owner)?.active === true
  }

  /**
   * The owner's keys, its token now reaching only `folders`, as the owner's latest launch named them.
   * `hostOnly` gives the owner's `orca mcp connect` key instead, capped to the host list.
   */
  grant(
    owner: string,
    folders: RelayFolders,
    hostRevocationGeneration?: number,
    hostOnly = false
  ): RelayKeys {
    if (this.deletedOwners.has(owner)) {
      throw new Error('This bot was deleted.')
    }
    const staleHostGrant =
      folders.host !== undefined &&
      hostRevocationGeneration !== undefined &&
      hostRevocationGeneration !== this.hostRevocationGeneration(owner)
    const tokens = hostOnly ? this.hostTokens : this.tokens
    const existingToken = tokens.get(owner)
    if (staleHostGrant && existingToken) {
      // Never let a stale launch overwrite a newer fresh grant (which may have re-enabled host).
      return { token: existingToken, identity: this.identityWith(owner, existingToken) }
    }
    const effective = staleHostGrant
      ? folders.bot !== undefined
        ? { bot: folders.bot }
        : {}
      : folders
    if (folders.host !== undefined && !staleHostGrant) {
      const current = this.hostRevocation.get(owner)
      if (current) {
        current.active = false
      }
    }
    let token = existingToken
    if (!token) {
      token = newToken()
      tokens.set(owner, token)
    }
    const reach = resolvedFolders(effective)
    // Every token of the owner, kept agents' included, reaches only what its latest launch named.
    for (const hash of this.hashesOf.get(owner) ?? []) {
      const grant = this.grants.get(hash)
      if (grant) {
        grant.folders = grant.hostOnly ? hostReach(reach) : reach
      }
    }
    this.set(
      hashToken(token),
      hostOnly ? { owner, folders: hostReach(reach), hostOnly } : { owner, folders: reach }
    )
    return { token, identity: this.identityWith(owner, token) }
  }

  /** The owner's identity key, minted with its first relay key and paired with `token`. */
  private identityWith(owner: string, token: string): string {
    let identity = this.identities.get(owner)
    if (!identity) {
      identity = newToken()
      this.identities.set(owner, identity)
    }
    this.pair(owner, token, identity)
    return identity
  }

  /** A relay key keeps the first identity it was paired with; another one handed back with it names no one. */
  private pair(owner: string, token: string, identity: string): void {
    const identityHash = hashToken(identity)
    const paired = this.identityOfToken.get(hashToken(token))
    if (paired !== undefined && paired !== identityHash) {
      return
    }
    this.identityOwners.set(identityHash, owner)
    this.identityOfToken.set(hashToken(token), identityHash)
  }

  /** A kept agent's token no daemon start holds any more; the owner's current one stays. */
  forget(token: string): void {
    const hash = hashToken(token)
    const grant = this.grants.get(hash)
    if (grant && this.tokens.get(grant.owner) !== token && !grant.hostOnly) {
      this.grants.delete(hash)
      this.hashesOf.get(grant.owner)?.delete(hash)
      this.forgetIdentityOf(hash)
    }
  }

  /** The identity key paired with a relay key that went, unless the owner still hands it out. */
  private forgetIdentityOf(tokenHash: string): void {
    const identityHash = this.identityOfToken.get(tokenHash)
    this.identityOfToken.delete(tokenHash)
    const owner = identityHash === undefined ? undefined : this.identityOwners.get(identityHash)
    const current = owner === undefined ? undefined : this.identities.get(owner)
    if (
      identityHash === undefined ||
      (current !== undefined && hashToken(current) === identityHash) ||
      [...this.identityOfToken.values()].includes(identityHash)
    ) {
      return
    }
    this.identityOwners.delete(identityHash)
  }

  /**
   * A kept agent's token from an earlier run of Orca, reaching `folders` as the current config names
   * them. With its identity key it becomes the owner's current pair when the owner has none yet, so
   * new launches share it; one without (from before the keys were split) never does, since its
   * agent's commands hold it. Unverified bot grants drop `host` so a daemon's cache can never grant
   * host MCP access blindly.
   */
  adopt(owner: string, token: string, folders: RelayFolders, identity?: string): void {
    if (this.revokedHashes.has(hashToken(token))) {
      return
    }
    const safeFolders =
      owner !== MCP_HOST_LIST_RELAY_OWNER && !VERIFIED_HOST_FOLDERS.has(folders)
        ? folders.bot
          ? { bot: folders.bot }
          : {}
        : folders
    this.set(hashToken(token), { owner, folders: resolvedFolders(safeFolders) })
    if (identity === undefined) {
      return
    }
    this.pair(owner, token, identity)
    if (!this.tokens.has(owner)) {
      this.tokens.set(owner, token)
      this.identities.set(owner, identity)
    }
  }

  /** Removes host MCP list access from every token of `owner`, keeping any bot home reach. */
  dropHost(owner: string): void {
    this.hostRevocation.set(owner, { gen: this.hostRevocationGeneration(owner) + 1, active: true })
    for (const hash of this.hashesOf.get(owner) ?? []) {
      const grant = this.grants.get(hash)
      if (grant?.folders.host !== undefined) {
        grant.folders = grant.folders.bot ? { bot: grant.folders.bot } : {}
      }
    }
  }

  /** The grant a relay key opens; an identity key opens none. */
  of(token: string): RelayGrant | undefined {
    return this.grants.get(hashToken(token))
  }

  /** Whom a relay key or an identity key names. */
  ownerOf(token: string): string | undefined {
    const hash = hashToken(token)
    return this.grants.get(hash)?.owner ?? this.identityOwners.get(hash)
  }

  /** The bot is being deleted: its keys end and it gets none until the deletion fails (`restored`). */
  deleted(owner: string): void {
    this.deletedOwners.add(owner)
    this.revoke(owner)
  }

  /** Whether the bot is being deleted, or was. */
  isDeleted(owner: string): boolean {
    return this.deletedOwners.has(owner)
  }

  /** The bot's deletion failed while its record stayed: it gets keys again, never the ended ones. */
  restored(owner: string): void {
    this.deletedOwners.delete(owner)
  }

  /** Every token of the owner stops working, kept agents' included. */
  revoke(owner: string): void {
    // Advance generation instead of deleting so in-flight grants captured before revoke stay stale.
    this.hostRevocation.set(owner, { gen: this.hostRevocationGeneration(owner) + 1, active: true })
    for (const hash of this.hashesOf.get(owner) ?? []) {
      this.grants.delete(hash)
      this.identityOfToken.delete(hash)
      this.revokedHashes.add(hash)
    }
    for (const [hash, named] of this.identityOwners) {
      if (named === owner) {
        this.identityOwners.delete(hash)
      }
    }
    this.hashesOf.delete(owner)
    this.tokens.delete(owner)
    this.hostTokens.delete(owner)
    this.identities.delete(owner)
  }

  clear(): void {
    this.grants.clear()
    this.tokens.clear()
    this.hostTokens.clear()
    this.deletedOwners.clear()
    this.revokedHashes.clear()
    this.hashesOf.clear()
    this.hostRevocation.clear()
    this.identities.clear()
    this.identityOwners.clear()
    this.identityOfToken.clear()
  }

  private set(hash: string, grant: RelayGrant): void {
    const earlier = this.grants.get(hash)
    if (earlier && earlier.owner !== grant.owner) {
      this.hashesOf.get(earlier.owner)?.delete(hash)
    }
    this.grants.set(hash, grant)
    const hashes = this.hashesOf.get(grant.owner) ?? new Set<string>()
    hashes.add(hash)
    this.hashesOf.set(grant.owner, hashes)
  }
}
