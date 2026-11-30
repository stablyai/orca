// Each agent process gets a temp folder of its own (agy binds fixed-name sockets under TMPDIR). A
// chat's agent runs in its chat's folder, which it keeps through an Orca restart under the terminal
// host; the folder is emptied only right before a fresh agent of that chat spawns, which happens
// only once the last one is gone. Anything else runs in a folder of its own run.

import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { unixSocketPathFits } from '../../../shared/network/unix-socket-path-limit'
import { ensureOwnedPrivateDir } from '../../daemon/endpoint/publication/daemon-socket-endpoint-path'
import { launchPreparationFailure } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { AcpStructuredConnection, ConnectAcpAgent } from '../process/acp-structured-connection'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { nativeChatScratchFolderName } from '../../native-chat/conversation-files/native-chat-scratch-folder'
import { providerRelayRunningChats } from '../../provider-relay/provider-relay-running-chats'
import { providerRelayRoute } from '../../provider-relay/provider-relay-route'
import { emptyOrSetAside, removeFolder } from './acp-temp-folder-removal'

const wipes = new Map<string, Promise<void>>()
const CHAT_FOLDER = /^[0-9a-f]{16}$/
const RUN_PREFIX = 'run-'
// Why: agent children bind sockets under TMPDIR; reported MCP proxy names run 43-46 bytes.
const SOCKET_UNDER_RUN_FOLDER = `/${'x'.repeat(16)}/${'x'.repeat(56)}`
/** Per root: chat folders with a launch of this app run still live (counted), which no sweep
 *  removes; a lost agent's chat counts no more, so a later sweep asks the daemons about it. */
const liveLaunches = new Map<string, Map<string, number>>()
const liveLaunch = (root: string, name: string): boolean =>
  (liveLaunches.get(root)?.get(name) ?? 0) > 0

function countLaunch(root: string, name: string, delta: 1 | -1): void {
  const counts = liveLaunches.get(root) ?? new Map<string, number>()
  liveLaunches.set(root, counts)
  const count = (counts.get(name) ?? 0) + delta
  if (count > 0) {
    counts.set(name, count)
  } else {
    counts.delete(name)
  }
}
/** Per root: run folders this app run made and hasn't removed. */
const madeThisRun = new Map<string, Set<string>>()
/** Per root: its run folders' sweep, and its chat folders', in flight or done (true). */
const runSweeps = new Map<string, Promise<void> | true>()
const chatSweeps = new Map<string, Promise<void> | true>()
/** Per root: a chat folder left behind while its sweep ran, so that sweep can't mark it done. */
const resweepRoots = new Set<string>()
/** Per root: when a chat folders' sweep may run again after one that couldn't finish, or after a
 *  launch left a folder behind. */
const chatSweepNext = new Map<string, number>()
// Why: an earlier run's agent left running keeps a sweep from finishing; each one lists every daemon.
const CHAT_RESWEEP_MS = 5 * 60_000
/** Per chat folder: its removal under way, which a fresh spawn of that chat waits for. */
const removingChat = new Map<string, Promise<void>>()

const chatFolderName = (sessionId: string): string =>
  nativeChatScratchFolderName(sessionId).slice(0, 16)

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

function listRoot(root: string): Promise<string[] | null> {
  return readdir(root).then(
    (names) => names,
    (error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? [] : null)
  )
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

/** Chat folders whose agent no terminal host runs now go (a chat's agent kept through a restart
 *  goes on in its folder), each removal one its chat's next spawn waits for. Until every daemon
 *  answers and no earlier run's agent runs, a later launch sweeps again. */
async function sweepChatFolders(root: string, logger?: StructuredAgentSessionLogger) {
  const chats = (await listRoot(root))?.filter((name) => CHAT_FOLDER.test(name))
  if (!chats?.length) {
    return chats !== undefined
  }
  // Each folder names its chat, so the daemons are asked about those chats alone. One with no
  // name never got as far as its agent's spawn.
  const owners = new Map<string, string | null>()
  for (const name of chats.filter((each) => !liveLaunch(root, each))) {
    owners.set(name, await readFile(join(root, name, OWNER_FILE), 'utf8').catch(() => null))
  }
  const named = [...new Set([...owners.values()].filter((owner) => owner !== null))]
  const running = await providerRelayRunningChats(named)
  if (!running) {
    return false
  }
  const kept = new Set(
    [...owners].flatMap(([name, owner]) => (owner && running.has(owner) ? [name] : []))
  )
  // One removal at a time: a background sweep never floods the disk.
  for (const name of owners.keys()) {
    if (kept.has(name) || liveLaunch(root, name)) {
      continue
    }
    chatFolder(join(root, name), logger).remove()
    await removingChat.get(join(root, name))
  }
  // An earlier run's agent still running may never be reattached here, so its exit leaves its
  // folder to a later launch's sweep.
  return !chats.some((name) => kept.has(name) && !liveLaunch(root, name))
}

/** Sweeps a root's chat folders in the background until one sweep finishes with nothing left to
 *  ask about; one that couldn't waits CHAT_RESWEEP_MS before a launch tries again. */
function sweepChatFoldersSoon(root: string, logger?: StructuredAgentSessionLogger): void {
  if (chatSweeps.has(root) || Date.now() < (chatSweepNext.get(root) ?? 0)) {
    return
  }
  resweepRoots.delete(root)
  const attempt = sweepChatFolders(root, logger)
    .catch(() => false)
    .then((swept) => {
      if (swept && !resweepRoots.has(root)) {
        chatSweeps.set(root, true)
        return
      }
      chatSweeps.delete(root)
      chatSweepNext.set(root, Date.now() + CHAT_RESWEEP_MS)
    })
  chatSweeps.set(root, attempt)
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

type Folder = { path: string; remove: () => void }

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

/** Names the chat a folder is for, so a hash shared with another chat is never emptied. */
const OWNER_FILE = '.orca-chat'

/** Empties the chat's folder for its fresh agent; false when another chat's name is on it. */
async function emptyChatFolder(path: string, sessionId: string): Promise<boolean> {
  await removingChat.get(path)
  const owner = await readFile(join(path, OWNER_FILE), 'utf8').catch(() => null)
  if (owner !== null && owner !== sessionId) {
    return false
  }
  await emptyOrSetAside(path, RUN_PREFIX)
  await mkdir(path, { mode: 0o700 })
  await writeFile(join(path, OWNER_FILE), sessionId, { mode: 0o600 })
  return true
}

/** The chat's folder, gone once its agent's exit is proven; its chat's next spawn waits for that. */
function chatFolder(path: string, logger?: StructuredAgentSessionLogger): Folder {
  return {
    path,
    remove: () => {
      const removal = removeFolder(path, logger).finally(() => {
        if (removingChat.get(path) === removal) {
          removingChat.delete(path)
        }
      })
      removingChat.set(path, removal)
    }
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
  const dataRoot = join(deps.dataDirectory, 'acp-temp', deps.spec.agent)
  const root = acpTempRoot(dataRoot, logger)
  // Only an agent this app can keep needs a folder that outlives it; elsewhere (serve mode,
  // Windows) each process gets a run folder of its own, as before.
  const chat = sessionId === undefined || !providerRelayRoute() ? null : chatFolderName(sessionId)
  if (chat !== null) {
    countLaunch(root, chat, 1)
  }
  let released = chat === null
  /** `left`: the chat's folder outlives this launch (its agent lost, or never reached), so a later
   *  launch's sweep asks the daemons about it. */
  const release = (left = true) => {
    if (!released && chat !== null) {
      released = true
      countLaunch(root, chat, -1)
      if (left) {
        resweepRoots.add(root)
        if (chatSweeps.get(root) === true) {
          // A finished sweep is asked for again, but no sooner than any other.
          chatSweeps.delete(root)
          chatSweepNext.set(
            root,
            Math.max(chatSweepNext.get(root) ?? 0, Date.now() + CHAT_RESWEEP_MS)
          )
        }
      }
    }
  }
  // Why: runs from before the /tmp root left their folders (about 1 GB each) in the data root.
  const roots = [...new Set([dataRoot, root])]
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
        hostSpawned = true
        if (!(await emptyChatFolder(chatFolderOf.path, sessionId))) {
          throw launchPreparationFailure(new Error('another chat holds this chat temp folder'))
        }
      }
    },
    beforeDirectSpawn: async () => {
      if (chatFolderOf === null || sessionId === undefined) {
        return
      }
      const emptied =
        !hostSpawned && (await emptyChatFolder(chatFolderOf.path, sessionId).catch(() => false))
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
