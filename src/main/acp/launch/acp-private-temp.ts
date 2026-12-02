// Each agent process gets a temp folder of its own (agy binds fixed-name sockets under TMPDIR). A
// chat's agent runs in its chat's folder, which it keeps through an Orca restart under the terminal
// host; the folder is emptied only right before a fresh agent of that chat spawns, which happens
// only once the last one is gone. Anything else runs in a folder of its own run.

import { createHash } from 'node:crypto'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { unixSocketPathFits } from '../../../shared/network/unix-socket-path-limit'
import { ensureOwnedPrivateDir } from '../../daemon/endpoint/publication/daemon-socket-endpoint-path'
import {
  AgentSessionPreSpawnError,
  launchPreparationFailure
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { KeptProviderRelayUnreachableError } from '../../provider-relay/provider-relay-kept-rebind'
import type { AcpStructuredConnection, ConnectAcpAgent } from '../process/acp-structured-connection'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { providerRelayRoute } from '../../provider-relay/provider-relay-route'
import { removeFolder } from './acp-temp-folder-removal'
import {
  CHAT_FOLDER,
  RUN_PREFIX,
  chatFolder,
  chatFolderName,
  countLaunch,
  emptyChatFolder,
  chatFolderLeftBehind,
  recordChatFolderRelay,
  listRoot,
  sweepChatFoldersSoon,
  type Folder
} from './acp-chat-temp-folders'

const wipes = new Map<string, Promise<void>>()
// Why: agent children bind sockets under TMPDIR; reported MCP proxy names run 43-46 bytes.
const SOCKET_UNDER_RUN_FOLDER = `/${'x'.repeat(16)}/${'x'.repeat(56)}`
/** Per root: run folders this app run made and hasn't removed. */
const madeThisRun = new Map<string, Set<string>>()
/** Per root: its run folders' sweep, in flight or done (true). */
const runSweeps = new Map<string, Promise<void> | true>()

const named = (map: Map<string, Set<string>>, root: string): Set<string> => {
  const names = map.get(root) ?? new Set<string>()
  map.set(root, names)
  return names
}

function wipeRootOnce(root: string, logger?: StructuredAgentSessionLogger): Promise<void> {
  let wipe = wipes.get(root)
  if (!wipe) {
    wipe = removeFolder(root, logger)
    wipes.set(root, wipe)
  }
  return wipe
}

/** Clear crash leftovers on first use of a root, then isolate each process in a new folder. */
export async function acpRunFolder(
  root: string,
  logger?: StructuredAgentSessionLogger
): Promise<{ path: string; remove(): Promise<void> }> {
  await wipeRootOnce(root, logger)
  await mkdir(root, { recursive: true })
  const path = await mkdtemp(join(root, 'run-'))
  return { path, remove: () => removeFolder(path, logger) }
}

/** The data root, or a private /tmp folder when a socket under a run folder would overflow sun_path. */
function acpTempRoot(dataRoot: string, logger?: StructuredAgentSessionLogger): string {
  const uid = process.getuid?.()
  const os = process.platform === 'darwin' ? 'darwin' : 'linux'
  if (uid === undefined || unixSocketPathFits(dataRoot + SOCKET_UNDER_RUN_FOLDER, os)) {
    return dataRoot
  }
  const owner = `/tmp/oacp-${uid}`
  try {
    ensureOwnedPrivateDir(owner, uid)
  } catch (error) {
    logger?.warn('ACP agent temp folder kept in the data folder', { scope: 'acp-temp', error })
    return dataRoot
  }
  // Why: a hash keeps the path short and stops two Orca copies wiping each other's runs.
  return join(owner, createHash('sha256').update(dataRoot).digest('hex').slice(0, 8))
}

/** Earlier runs' run folders and other leftovers go before a launch makes its own. */
async function sweepRunFolders(root: string, logger?: StructuredAgentSessionLogger) {
  const listed = await listRoot(root)
  const gone = listed?.filter(
    (name) => !CHAT_FOLDER.test(name) && !madeThisRun.get(root)?.has(name)
  )
  // One at a time: a background cleanup never floods the disk.
  for (const name of gone ?? []) {
    await removeFolder(join(root, name), logger)
  }
  return listed !== null
}

/** Runs a root's sweep once it succeeds; a failed one is tried again by a later launch. */
function sweepOnce(
  done: Map<string, Promise<void> | true>,
  root: string,
  sweep: () => Promise<boolean>
): Promise<void> {
  const prior = done.get(root)
  if (prior) {
    return prior === true ? Promise.resolve() : prior
  }
  const attempt = sweep().then(
    (swept) => {
      if (swept) {
        done.set(root, true)
      } else {
        done.delete(root)
      }
    },
    () => void done.delete(root)
  )
  done.set(root, attempt)
  return attempt
}

/** A folder of one process's own, gone with it. */
async function oneRunFolder(root: string, logger?: StructuredAgentSessionLogger): Promise<Folder> {
  const path = await mkdtemp(join(root, RUN_PREFIX))
  const name = path.slice(root.length + 1)
  named(madeThisRun, root).add(name)
  return {
    path,
    remove: () => void removeFolder(path, logger).finally(() => madeThisRun.get(root)?.delete(name))
  }
}

export type AcpPrivateTemp<Connection> = {
  /** The folder as TMPDIR, TEMP and TMP, for a spawn that doesn't go through `connect`. */
  env: Record<string, string>
  connect: ConnectAcpAgent<Connection>
  /** Right before the terminal host spawns a fresh agent for the chat: its folder is emptied. */
  beforeHostSpawn: () => Promise<void>
  /** Before a direct spawn, the last wait: the chat's folder emptied, or one of the spawn's own. */
  beforeDirectSpawn: () => Promise<void>
  /** For a launch that never connects: a folder of its own goes. */
  discard: () => void
}

const tempEnv = (path: string) => ({ TMPDIR: path, TEMP: path, TMP: path })

/**
 * The launch's temp folder. A chat's (with `sessionId`) is its chat's: a reattached agent goes on
 * in it, only a fresh spawn empties it, and a proven exit removes it. If emptying fails, or the host
 * may have spawned an agent for this launch already, a direct spawn runs in a folder of its own.
 */
export async function acpPrivateTempConnect<
  Connection extends Pick<AcpStructuredConnection, 'onExit'> = AcpStructuredConnection
>(
  deps: Pick<AcpStructuredSessionAdapterDeps, 'dataDirectory' | 'logger'> & {
    spec: Pick<AcpStructuredSessionAdapterDeps['spec'], 'agent'>
    connect: ConnectAcpAgent<Connection>
  },
  closedBeforeSpawn: () => void,
  /** The chat a structured launch is for; a task or listing has none, and never outlives Orca. */
  sessionId?: string
): Promise<AcpPrivateTemp<Connection>> {
  const { logger } = deps
  // Only an agent this app can keep needs a folder that outlives it; elsewhere (serve mode,
  // Windows) each process gets a run folder of its own, as before.
  const chat = sessionId === undefined || !providerRelayRoute() ? null : chatFolderName(sessionId)
  const legacyDataRoot = join(deps.dataDirectory, 'acp-temp', deps.spec.agent)
  // Kept chat folders use a separate sibling root so older builds' wipeRootOnce on acp-temp/<agent>
  // never deletes a live kept agent's temp tree on downgrade.
  const dataRoot =
    chat === null ? legacyDataRoot : join(deps.dataDirectory, 'acp-kept-temp', deps.spec.agent)
  const root = acpTempRoot(dataRoot, logger)
  if (chat !== null) {
    countLaunch(root, chat, 1)
  }
  let released = chat === null
  /** The relay the chat's agent runs as, once the host started or kept it. */
  let relayId: string | undefined
  /** `left`: the chat's folder outlives this launch (its agent lost, or never reached), so a later
   *  launch's sweep asks the daemons about it. */
  const release = (left = true) => {
    if (!released && chat !== null) {
      released = true
      countLaunch(root, chat, -1)
      if (left && sessionId !== undefined) {
        chatFolderLeftBehind(root, chat, { chatKey: sessionId, ...(relayId ? { relayId } : {}) })
      }
    }
  }
  // Why: runs from before the /tmp root (and before acp-kept-temp) left their folders in acp-temp.
  const roots = [...new Set([dataRoot, root, legacyDataRoot])]
  await Promise.all(roots.map((at) => sweepOnce(runSweeps, at, () => sweepRunFolders(at, logger))))
  // No launch waits on the daemons' lists; a chat's own folder is never one this sweeps.
  for (const at of roots) {
    sweepChatFoldersSoon(at, logger)
  }
  const own = await mkdir(root, { recursive: true })
    .then(() => (chat === null ? oneRunFolder(root, logger) : null))
    .catch((error: unknown) => {
      release()
      throw launchPreparationFailure(error)
    })
  const chatFolderOf = chat === null ? null : chatFolder(join(root, chat), logger)
  let hostSpawned = false
  let direct: Folder | null = own
  let connected = false
  return {
    env: tempEnv(own?.path ?? chatFolderOf?.path ?? root),
    beforeHostSpawn: async () => {
      if (chatFolderOf !== null && sessionId !== undefined) {
        if (!(await emptyChatFolder(chatFolderOf.path, sessionId))) {
          throw launchPreparationFailure(new Error('another chat holds this chat temp folder'))
        }
        hostSpawned = true
      }
    },
    beforeDirectSpawn: async () => {
      if (chatFolderOf === null || sessionId === undefined) {
        return
      }
      let emptied = false
      if (!hostSpawned) {
        try {
          emptied = await emptyChatFolder(chatFolderOf.path, sessionId)
        } catch (error) {
          if (error instanceof KeptProviderRelayUnreachableError) {
            throw new AgentSessionPreSpawnError(error)
          }
        }
      }
      // A file still held open (Windows) keeps the folder; this spawn gets one of its own.
      direct = emptied ? chatFolderOf : await oneRunFolder(root, logger)
    },
    discard: () => {
      if (!connected) {
        connected = true
        direct?.remove()
        release()
      }
    },
    connect: (launch, options) => {
      connected = true
      // A relayed agent runs in its chat's folder, which the host spawned it with.
      const folder = options.relayed ? (own ?? chatFolderOf) : direct
      relayId = options.relayed?.child.relayId
      if (relayId !== undefined && folder === chatFolderOf && chatFolderOf && sessionId) {
        void recordChatFolderRelay(chatFolderOf.path, sessionId, relayId).catch(() => {})
      }
      try {
        closedBeforeSpawn()
        const env = folder && !options.relayed ? tempEnv(folder.path) : {}
        const connection = deps.connect({ ...launch, env: { ...launch.env, ...env } }, options)
        // An exit the host couldn't prove leaves the chat's folder to the chat's next spawn.
        connection.onExit((exit) => {
          const lost = exit.outcomeLost === true && folder === chatFolderOf
          if (!lost) {
            folder?.remove()
          }
          release(lost || folder !== chatFolderOf)
        })
        return connection
      } catch (error) {
        if (!options.relayed) {
          folder?.remove()
        }
        release()
        throw error
      }
    }
  }
}
