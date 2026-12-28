// A session's MCP servers as its agent CLI gets them: a bot's own tools and the host list's servers.
// A server with saved headers or Orca's own sign-in becomes Orca's relay address plus a token, so no
// saved value reaches the CLI's argv, env or config, and so does a command server Orca runs once for
// every session. A bot's commands get only its identity key, which names the bot to the runtime and
// opens no tool; its relay key reaches only the agent's MCP config.
import { BotFailureError } from '../../shared/bots/core/bot-failure-copy'
import type { BotToolServer } from '../../shared/bot-tools'
import {
  BOT_TOOLS_TOKEN_ENV,
  MCP_TOKEN_ENV
} from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  MCP_HOST_LIST_RELAY_OWNER,
  relayToolUrl,
  type BotToolRelay,
  type RelayFolders
} from '../bots/tool-relay/bot-tool-relay'
import { relayProcessUrl } from '../bots/tool-relay/bot-tool-relay-grants'
import type { ToolRelayKeep } from '../bots/tool-relay/bot-tool-relay-fronts'

const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1']

/** A bot's session, whose own tools and token come from its home folder; null for any other session. */
export type SessionMcpBot = { botId: string; folder: string } | null

/** The host list's servers a session gets, from the list kept in `folder`. */
export type SessionHostMcpServers = {
  folder: string
  servers: readonly BotToolServer[]
  /** The command servers among them Orca runs once on the host, by name to their id. */
  sharedProcesses?: ReadonlyMap<string, string>
}

const relayed = (server: BotToolServer): server is BotToolServer & { credential: string } =>
  'url' in server && server.credential !== undefined

/** A session's servers ready for its CLI; only `SessionMcpTools.for` (or the empty singletons) makes one, so no saved value slips through. */
export class SessionMcpTools {
  static readonly none = new SessionMcpTools([], {}, {}, false, new Set(), null, null, false, null)
  /** Non-bot launch whose host MCP config file and `.orca` directory are absent (`ENOENT`). */
  static readonly noneWithAbsentHostConfig = new SessionMcpTools(
    [],
    {},
    {},
    false,
    new Set(),
    null,
    null,
    true,
    null
  )
  // A private member makes the type nominal: a plain object with the same fields isn't one.
  declare private readonly nominal: true

  private constructor(
    readonly servers: readonly BotToolServer[],
    /** Added to the CLI's environment. */
    readonly env: Readonly<Record<string, string>>,
    /** Added to the environment of the commands the CLI runs, not the CLI's own. */
    readonly commandEnv: Readonly<Record<string, string>>,
    /** Some server goes through the relay, so the CLI must reach loopback directly. */
    readonly relayed: boolean,
    /** Which of `servers` came from the host's list, which the `/mcp` tray shows as Orca's. */
    readonly hostNames: ReadonlySet<string>,
    /**
     * The daemon start whose tool relay front the servers' address is: that start holds its token for
     * as long as the agent runs, so the agent may outlive this app there. Null: the address and token
     * end with the app.
     */
    readonly front: string | null,
    /** Owning bot id when these tools belong to a bot session; null for non-bot sessions. */
    readonly botId: string | null,
    /** True only when the non-bot host MCP config file and `.orca` directory are absent (`ENOENT`). */
    readonly hostMcpConfigAbsent: boolean = false,
    /** A bot launch's relay key, which `servers` carry outright and the environment never does. */
    private readonly relayKey: string | null = null
  ) {}

  /**
   * A bot's launch always gets its keys, whichever agent runs it: its servers carry its relay key,
   * and its environment its identity key, by which the `orca` calls the session makes name the bot.
   * Any other session gets the host's token, which names no bot, and only when one of its servers
   * goes through the relay. On a shared name the bot's own server wins over the host list's. A
   * terminal's launch (`terminal`) always names the token by its variable and carries it in env:
   * its argv lands in shell history.
   */
  static async for(
    relay: Pick<BotToolRelay, 'grant'>,
    launch: {
      bot: SessionMcpBot
      agent: string
      terminal?: boolean
      /** A chat's launch the terminal daemon runs, whose agent may outlive the app on its front. */
      keepFor?: ToolRelayKeep
      hostRevocationGeneration?: number
    },
    sources: { own?: readonly BotToolServer[]; host?: SessionHostMcpServers | undefined }
  ): Promise<SessionMcpTools> {
    const own = sources.own ?? []
    const ownNames = new Set(own.map((server) => server.name))
    const host = (sources.host?.servers ?? []).filter((server) => !ownNames.has(server.name))
    if ([...own, ...host].some((server) => 'url' in server && hasHeaders(server))) {
      // Header values live in the credential store; one here was never migrated, so it never launches.
      throw new BotFailureError('toolValuesUnmoved')
    }
    const sharedProcesses = sources.host?.sharedProcesses ?? new Map<string, string>()
    const sharedId = (server: BotToolServer): string | undefined =>
      'url' in server ? undefined : sharedProcesses.get(server.name)
    const hostRelayed = host.some((server) => relayed(server) || sharedId(server) !== undefined)
    if (!launch.bot && !hostRelayed) {
      return host.length === 0
        ? SessionMcpTools.none
        : new SessionMcpTools(
            host,
            {},
            {},
            false,
            new Set(host.map((server) => server.name)),
            null,
            null
          )
    }
    // A bot that takes the host list keeps its reach to it even while none of its servers is relayed.
    const folders: RelayFolders = {
      ...(launch.bot ? { bot: launch.bot.folder } : {}),
      ...(sources.host ? { host: sources.host.folder } : {})
    }
    const { origin, token, identity, front } = await relay.grant(
      launch.bot?.botId ?? MCP_HOST_LIST_RELAY_OWNER,
      folders,
      {
        ...(launch.keepFor === undefined ? {} : { keepFor: launch.keepFor }),
        ...(launch.hostRevocationGeneration === undefined
          ? {}
          : { hostRevocationGeneration: launch.hostRevocationGeneration })
      }
    )
    const tokenName = launch.bot ? BOT_TOOLS_TOKEN_ENV : MCP_TOKEN_ENV
    // Claude and Pi expand `${VAR}` in a server's headers, so a non-bot config names only the variable.
    const referencesEnv =
      launch.terminal === true || (!launch.bot && ENV_REFERENCING_AGENTS.has(launch.agent))
    // A bot's identity key names it to the runtime and opens nothing; the host's token only opens
    // servers, so an agent whose config carries it outright never gets it in env, where every
    // command it runs would see it.
    const tokenEnv = referencesEnv
      ? { [tokenName]: token }
      : launch.bot
        ? { [tokenName]: identity }
        : {}
    const authorization = referencesEnv ? `Bearer \${${tokenName}}` : `Bearer ${token}`
    const viaRelay = (server: BotToolServer, url: string): BotToolServer => ({
      name: server.name,
      url,
      transport: 'http',
      headers: { authorization }
    })
    // Antigravity rejects array tool parameters without `items` and regexes Go can't compile; relayed
    // servers normalize them.
    const normalize = launch.agent === 'antigravity'
    const throughRelay =
      (scope: keyof RelayFolders) =>
      (server: BotToolServer): BotToolServer => {
        if (relayed(server)) {
          return viaRelay(server, relayToolUrl(origin, scope, server.credential, normalize))
        }
        const process = scope === 'host' ? sharedId(server) : undefined
        return process === undefined
          ? server
          : viaRelay(server, relayProcessUrl(origin, process, normalize))
      }
    // Codex saves its own env into shell snapshots on disk, so only the commands it runs get the token.
    const commandsOnly = launch.agent === 'codex' && launch.terminal !== true
    return new SessionMcpTools(
      [...own.map(throughRelay('bot')), ...host.map(throughRelay('host'))],
      commandsOnly ? {} : tokenEnv,
      commandsOnly ? tokenEnv : {},
      own.some(relayed) || hostRelayed,
      new Set(host.map((server) => server.name)),
      front ?? null,
      launch.bot?.botId ?? null,
      false,
      launch.bot && !referencesEnv ? token : null
    )
  }

  /** A bot launch whose servers carry its relay key outright. */
  get carriesRelayKey(): boolean {
    return this.relayKey !== null && this.servers.some(isRelayedServer)
  }

  /**
   * For servers sent on argv, where every local user can read their headers: each names the relay
   * key's variable and the environment carries the relay key in place of the identity key, as before
   * the keys were split. Only a bot's launch changes.
   */
  namingRelayKeyInEnv(): SessionMcpTools {
    if (!this.carriesRelayKey || this.relayKey === null) {
      return this
    }
    const authorization = `Bearer \${${BOT_TOOLS_TOKEN_ENV}}`
    const key = { [BOT_TOOLS_TOKEN_ENV]: this.relayKey }
    const inCommands = BOT_TOOLS_TOKEN_ENV in this.commandEnv
    return new SessionMcpTools(
      this.servers.map((server) =>
        isRelayedServer(server) ? { ...server, headers: { authorization } } : server
      ),
      inCommands ? this.env : { ...this.env, ...key },
      inCommands ? { ...this.commandEnv, ...key } : this.commandEnv,
      this.relayed,
      this.hostNames,
      this.front,
      this.botId,
      this.hostMcpConfigAbsent,
      null
    )
  }

  /**
   * The launch carries a token this run of Orca's tool relay issued (a bot's, or a delivered server
   * addressed through the relay), which ends with this app; one a daemon start holds behind its front
   * doesn't. Read after `beside`: a relayed server the agent's own one replaced reaches the CLI with
   * no token.
   */
  get appBound(): boolean {
    return this.front === null && this.usesRelay
  }

  /** Something the agent gets reaches the relay (a token, or a server addressed through it). */
  get usesRelay(): boolean {
    return (
      Object.keys(this.env).length > 0 ||
      Object.keys(this.commandEnv).length > 0 ||
      this.servers.some(isRelayedServer)
    )
  }

  /** Without the servers that carry the bot's relay key; the identity key stays. */
  withoutRelayKey(): SessionMcpTools {
    if (!this.carriesRelayKey) {
      return this
    }
    const servers = this.servers.filter((server) => !isRelayedServer(server))
    const names = new Set(servers.map((server) => server.name))
    return new SessionMcpTools(
      servers,
      this.env,
      this.commandEnv,
      false,
      new Set([...this.hostNames].filter((name) => names.has(name))),
      this.front,
      this.botId,
      this.hostMcpConfigAbsent,
      null
    )
  }

  /**
   * Without the host list's servers named like one of the agent's own (`taken`), which would merge
   * into or shadow it; the agent's own server runs instead. A bot's own servers are kept.
   */
  beside(taken: Iterable<string>): { tools: SessionMcpTools; skipped: string[] } {
    const names = new Set(taken)
    const skipped = new Set([...this.hostNames].filter((name) => names.has(name)))
    if (skipped.size === 0) {
      return { tools: this, skipped: [] }
    }
    const nextServers = this.servers.filter((server) => !skipped.has(server.name))
    const nextRelayed = nextServers.some(isRelayedServer)
    const stripMcpToken = (
      record: Readonly<Record<string, string>>
    ): Readonly<Record<string, string>> => {
      if (nextRelayed || !(MCP_TOKEN_ENV in record)) {
        return record
      }
      const { [MCP_TOKEN_ENV]: _dropped, ...rest } = record
      return rest
    }
    return {
      tools: new SessionMcpTools(
        nextServers,
        stripMcpToken(this.env),
        stripMcpToken(this.commandEnv),
        nextRelayed,
        new Set([...this.hostNames].filter((name) => !skipped.has(name))),
        this.front,
        this.botId,
        false,
        this.relayKey
      ),
      skipped: [...skipped]
    }
  }
}

const isRelayedServer = (server: BotToolServer): boolean =>
  'url' in server && server.headers?.authorization !== undefined

const hasHeaders = (server: BotToolServer): boolean =>
  'url' in server && Object.keys(server.headers ?? {}).length > 0

const ENV_REFERENCING_AGENTS: ReadonlySet<string> = new Set(['claude', 'pi'])

/** Ensures loopback hosts are listed in both NO_PROXY spellings so relayed MCP calls bypass proxies. */
export function withLoopbackNoProxy(env: Readonly<Record<string, string>>): Record<string, string> {
  const existing = [env.NO_PROXY, env.no_proxy]
    .flatMap((value) => (value ?? '').split(','))
    .map((entry) => entry.trim())
    .filter(Boolean)
  const noProxy = [...new Set([...existing, ...LOOPBACK_HOSTS])].join(',')
  return { ...env, NO_PROXY: noProxy, no_proxy: noProxy }
}

/** `env` with the tools' additions, and loopback added to both NO_PROXY spellings when needed. */
export function withSessionMcpToolsEnv(
  env: Record<string, string>,
  tools: SessionMcpTools
): Record<string, string> {
  if (!tools.relayed) {
    return Object.keys(tools.env).length > 0 ? { ...env, ...tools.env } : env
  }
  // Both CLIs send loopback calls into HTTP(S)_PROXY unless NO_PROXY names loopback.
  return withLoopbackNoProxy({ ...env, ...tools.env })
}
