// Which MCP servers a new chat session gets from Orca, decided on the host that runs it: a bot's own
// tools in its home folder, and the host's list for every session (a bot only when it opts in),
// filtered by the session's agent and workspace.
import { BoundedMap } from '../../shared/collections/bounded-map'
import { mcpServerWorkspaceKeyOf } from '../../shared/mcp-servers/mcp-servers'
import type { Bot } from '../../shared/bot-types'
import { currentBotToolsRevision, readBotLaunchServers } from '../bots/bot-tools-file'
import {
  advanceBotToolsEpoch,
  botToolsEpoch,
  type BotLaunchedTools
} from '../bots/bot-tools-revision'
import { onMcpHostListSignInChanged } from './mcp-host-list-sign-in'
import { botToolRelay, type BotToolRelay } from '../bots/tool-relay/bot-tool-relay'
import {
  mcpHostListAtEpoch,
  mcpServersWithDigestsForLaunch,
  type LaunchWorkspace,
  type McpHostListRead
} from './mcp-host-list-launch'
import { mcpHostListFolder } from './mcp-host-list-folder'
import { botHostMcpAccess } from './bot-host-mcp-access'
import { SessionMcpTools, type SessionHostMcpServers } from './session-mcp-tools'

// An Orca sign-in to a host-list server is a list change its chats compare: only one whose server
// it is restarts (its digest names the grant, never a token refresh or a lost sign-in).
onMcpHostListSignInChanged(() => advanceBotToolsEpoch(mcpHostListFolder()))

/** `sessionId`: a chat's, whose agent may keep its tools across a restart (absent: a check's). */
type LaunchRecord = { sessionId?: string; provider: string; location: { workspaceId: string } }
type HostWorkspace = LaunchWorkspace

function sameHostWorkspace(a: HostWorkspace, b: HostWorkspace): boolean {
  if (a === b) {
    return true
  }
  if (a === 'any' || b === 'any') {
    return false
  }
  return a.key === b.key && (a.fallbackKey ?? null) === (b.fallbackKey ?? null)
}

/** What a launch read of the host list: the server set this session resolved, and how to read it again. */
export type HostLaunchedTools = {
  folder: string
  agent: string
  workspace: HostWorkspace
  /** Each resolved server's digest, by name (`mcpServersForLaunch`). */
  digests: Readonly<Record<string, string>>
  /** The list's epoch read before it: Orca's own writes and sign-ins since then advance it. */
  epoch: number
}

/** What a session launched with: its bot's own tools, and the host list's servers it got. */
export type SessionLaunchedTools = { bot: BotLaunchedTools | null; host: HostLaunchedTools | null }

type HostRead = { host: SessionHostMcpServers; launched: HostLaunchedTools }

/** The host list's servers for this launch, maybe none; undefined when the list can't be read. */
async function hostServersFor(
  agent: string,
  workspace: HostWorkspace,
  given: string | undefined,
  read?: (folder: string, epoch: number) => ReturnType<McpHostListRead>
): Promise<HostRead | undefined> {
  const folder = given ?? mcpHostListFolder()
  // Read before the list: a write in between makes this launch look stale, never current.
  const epoch = botToolsEpoch(folder)
  try {
    const { servers, sharedProcesses, digests } = await mcpServersWithDigestsForLaunch(
      agent,
      workspace,
      folder,
      read ? (listFolder) => read(listFolder, epoch) : undefined
    )
    return {
      host: { folder, servers, sharedProcesses },
      launched: { folder, agent, workspace, digests, epoch }
    }
  } catch (error) {
    // A broken list never stops a chat starting; its settings page shows the file's problem.
    console.warn(
      '[mcp-servers] the host list could not be read; this session starts without it',
      error
    )
    return undefined
  }
}

/**
 * The session's servers. `bot` is the bot whose home the session runs in, or null. `launched` is
 * what the session's next turns compare against to pick up a change to the servers it got; null
 * when the host list couldn't be read.
 */
export async function sessionMcpLaunchTools(
  bot: Pick<Bot, 'id' | 'hostMcpServers'> | null,
  record: LaunchRecord,
  launchDirectory: string,
  deps: {
    relay?: Pick<BotToolRelay, 'grant'> & Partial<Pick<BotToolRelay, 'hostRevocationGeneration'>>
    hostFolder?: string
    relays?: boolean
    /** The launch attempt the tools are for; its front pin is its own. */
    spawnToken?: string
    /** Live check for whether the bot is still opted in to host MCP right before granting. */
    isHostMcpEnabled?: () => boolean
    /** Optional bound Project primary repo key so project-scoped host MCP servers apply to the bot. */
    projectWorkspaceKey?: string | null
  } = {}
): Promise<{ tools: SessionMcpTools; launched: SessionLaunchedTools | null }> {
  const relay = deps.relay ?? botToolRelay
  // Only an agent the terminal daemon runs may outlive the app, so only its tools reach a front.
  const keep =
    deps.relays && record.sessionId
      ? {
          keepFor: {
            chatKey: record.sessionId,
            cwd: launchDirectory,
            ...(deps.spawnToken ? { spawnToken: deps.spawnToken } : {})
          }
        }
      : {}
  const sessionKey = mcpServerWorkspaceKeyOf(record.location.workspaceId)
  if (bot) {
    const hostGen = relay.hostRevocationGeneration?.(bot.id)
    const own = await readBotLaunchServers(launchDirectory)
    // Bot chats scope by the bot's own home folder first, falling back to its bound project's primary repo.
    const workspace: HostWorkspace = deps.projectWorkspaceKey
      ? { key: sessionKey, fallbackKey: deps.projectWorkspaceKey }
      : { key: sessionKey }
    const read = bot.hostMcpServers
      ? await hostServersFor(record.provider, workspace, deps.hostFolder)
      : undefined
    // Re-check opt-in and revocation right before granting so a concurrent disable cannot be undone.
    const stillEnabled =
      bot.hostMcpServers === true &&
      (deps.isHostMcpEnabled ? deps.isHostMcpEnabled() : true) &&
      (hostGen === undefined || relay.hostRevocationGeneration?.(bot.id) === hostGen)
    // A list it can't read keeps the token's reach, so the bot's running chats keep theirs.
    const host = stillEnabled ? (read?.host ?? botHostMcpAccess(true, deps.hostFolder)) : undefined
    const tools = await SessionMcpTools.for(
      relay,
      {
        bot: { botId: bot.id, folder: launchDirectory },
        agent: record.provider,
        ...keep,
        ...(hostGen === undefined ? {} : { hostRevocationGeneration: hostGen })
      },
      { own: own.servers, ...(host ? { host } : {}) }
    )
    return {
      tools,
      launched: { bot: own.launched, host: stillEnabled ? (read?.launched ?? null) : null }
    }
  }
  const read = await hostServersFor(record.provider, { key: sessionKey }, deps.hostFolder)
  if (!read) {
    return { tools: SessionMcpTools.none, launched: null }
  }
  // Recorded even with no server on, so turning one on reaches the session's next turn.
  const tools =
    read.host.servers.length > 0
      ? await SessionMcpTools.for(
          relay,
          {
            bot: null,
            agent: record.provider,
            ...keep
          },
          { host: read.host }
        )
      : SessionMcpTools.none
  return { tools, launched: { bot: null, host: read.launched } }
}

/**
 * No I/O: whether Orca itself wrote or signed in to the bot's tools or the host list since launch.
 * A host-list write may not touch this session's servers; `sessionLaunchToolsChanged` decides.
 */
export function sessionLaunchToolsOutdated(launched: SessionLaunchedTools): boolean {
  return (
    (launched.bot !== null && botToolsEpoch(launched.bot.folder) !== launched.bot.epoch) ||
    (launched.host !== null && botToolsEpoch(launched.host.folder) !== launched.host.epoch)
  )
}

/**
 * Whether the bot's tools changed (reread, so edits made outside Orca count too), or a host-list
 * server this session got, or would get now, did. `delivered` is what the session's agent took of
 * the list at launch: a server it left out (its own of the name won) or an agent that takes none
 * makes an edit not this session's. The list is Orca's own file, so it's reread only after Orca
 * wrote or signed in to it; an edit that isn't this session's moves the recorded epoch on instead.
 */
export async function sessionLaunchToolsChanged(
  launched: SessionLaunchedTools,
  delivered: ReadonlySet<string> | 'ignored' | undefined,
  currentWorkspace?: HostWorkspace
): Promise<boolean> {
  if (
    launched.bot &&
    (await currentBotToolsRevision(launched.bot.folder)) !== launched.bot.revision
  ) {
    return true
  }
  const host = launched.host
  if (!host) {
    return false
  }
  const targetWorkspace: HostWorkspace = currentWorkspace ?? host.workspace
  const workspaceChanged = !sameHostWorkspace(targetWorkspace, host.workspace)
  const epoch = botToolsEpoch(host.folder)
  if ((!workspaceChanged && epoch === host.epoch) || delivered === 'ignored') {
    host.epoch = epoch
    return false
  }
  const now = await hostServersFor(host.agent, targetWorkspace, host.folder, mcpHostListAtEpoch)
  if (!now) {
    // The list can't be read now: the next turn compares again, so a change isn't lost.
    return false
  }
  // Not knowing what it got, count every server it launched with as its own.
  const got = delivered ?? new Set(Object.keys(host.digests))
  if (touchesSession(host.digests, now.launched.digests, got)) {
    return true
  }
  // Not this session's: nothing to act on.
  host.epoch = epoch
  host.workspace = targetWorkspace
  return false
}

type HostChanges = ReadonlyMap<string, 'removed' | 'changed'>
const NO_CHANGES: HostChanges = new Map()
/** The last comparison per launch, by list epoch: a tray polls status while nothing moves it. */
const comparedAt = new WeakMap<
  HostLaunchedTools,
  { epoch: number; changes: Promise<HostChanges> }
>()

/**
 * The host-list servers this running session got that Orca has since removed or changed, by name:
 * the session keeps the launch's copy until its next turn restarts it. Compares only after Orca
 * wrote or signed in to the list, once per list epoch, and moves nothing on, so
 * `sessionLaunchToolsChanged` still acts.
 */
export function sessionHostMcpChanges(
  launched: SessionLaunchedTools,
  delivered: ReadonlySet<string> | 'ignored' | undefined,
  currentWorkspace?: HostWorkspace
): Promise<HostChanges> {
  const host = launched.host
  if (!host || delivered === 'ignored') {
    return Promise.resolve(NO_CHANGES)
  }
  const targetWorkspace: HostWorkspace = currentWorkspace ?? host.workspace
  const workspaceChanged = !sameHostWorkspace(targetWorkspace, host.workspace)
  const epoch = botToolsEpoch(host.folder)
  if (!workspaceChanged && epoch === host.epoch) {
    return Promise.resolve(NO_CHANGES)
  }
  const seen = comparedAt.get(host)
  if (!workspaceChanged && seen?.epoch === epoch) {
    return seen.changes
  }
  // Not knowing what it got, count every server it launched with as its own.
  const got = delivered ?? new Set(Object.keys(host.digests))
  if (got.size === 0) {
    return Promise.resolve(NO_CHANGES)
  }
  const changes = compareHostServers(host, targetWorkspace, got).then((compared) => {
    // A list that can't be read now is compared again on the next poll.
    if (compared === null) {
      comparedAt.delete(host)
    }
    return compared ?? NO_CHANGES
  })
  if (!workspaceChanged) {
    comparedAt.set(host, { epoch, changes })
  }
  return changes
}

async function compareHostServers(
  host: HostLaunchedTools,
  targetWorkspace: HostWorkspace,
  got: ReadonlySet<string>
): Promise<HostChanges | null> {
  const now = await hostServersFor(host.agent, targetWorkspace, host.folder, mcpHostListAtEpoch)
  if (!now) {
    return null
  }
  const after = now.launched.digests
  return new Map(
    Object.entries(host.digests).flatMap(([name, digest]) =>
      !got.has(name) || after[name] === digest
        ? []
        : [[name, Object.hasOwn(after, name) ? 'changed' : 'removed'] as const]
    )
  )
}

/** Two LRUs, so chats that launched with no server can't evict the ones that launched with some. */
export function createSessionLaunchedToolsStore(maxEntries = 2_000): {
  set: (sessionId: string, launched: SessionLaunchedTools | null) => void
  get: (sessionId: string) => SessionLaunchedTools | undefined
  getWithServers: (sessionId: string) => SessionLaunchedTools | undefined
} {
  const withServers = new BoundedMap<string, SessionLaunchedTools>({ maxEntries })
  const emptyHostOnly = new BoundedMap<string, SessionLaunchedTools>({ maxEntries })
  const hasServers = (launched: SessionLaunchedTools): boolean =>
    launched.bot !== null ||
    (launched.host !== null && Object.keys(launched.host.digests).length > 0)
  return {
    set: (sessionId, launched) => {
      if (!launched) {
        withServers.delete(sessionId)
        emptyHostOnly.delete(sessionId)
      } else if (hasServers(launched)) {
        withServers.set(sessionId, launched)
        emptyHostOnly.delete(sessionId)
      } else {
        emptyHostOnly.set(sessionId, launched)
        withServers.delete(sessionId)
      }
    },
    get: (sessionId) => withServers.get(sessionId) ?? emptyHostOnly.get(sessionId),
    getWithServers: (sessionId) => withServers.get(sessionId)
  }
}

/** A new server whose name the agent's own config already has restarts once; reading the agent's
 *  config every turn to spare it would cost more. */
function touchesSession(
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>,
  delivered: ReadonlySet<string>
): boolean {
  const leftOut = (name: string) => Object.hasOwn(before, name) && !delivered.has(name)
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].some(
    (name) => !leftOut(name) && before[name] !== after[name]
  )
}
