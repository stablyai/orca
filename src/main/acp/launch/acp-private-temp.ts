// Each agent process gets a temp folder of its own (agy binds fixed-name sockets under TMPDIR). A
// chat's agent runs in its chat's folder, which it keeps through an Orca restart under the terminal
// host; the folder is emptied only right before a fresh agent of that chat spawns, which happens
// only once the last one is gone. Anything else runs in a folder of its own run.

import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { unixSocketPathFits } from '../../../shared/network/unix-socket-path-limit'
import { ensureOwnedPrivateDir } from '../../daemon/endpoint/publication/daemon-socket-endpoint-path'
import { launchPreparationFailure } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { AcpStructuredConnection, ConnectAcpAgent } from '../process/acp-structured-connection'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { nativeChatScratchFolderName } from '../../native-chat/conversation-files/native-chat-scratch-folder'
import { peekOpenedAgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store-slot'

const wipes = new Map<string, Promise<void>>()
const CHAT_FOLDER = /^[0-9a-f]{16}$/
const RUN_PREFIX = 'run-'
// Why: agent children bind sockets under TMPDIR; reported MCP proxy names run 43-46 bytes.
const SOCKET_UNDER_RUN_FOLDER = `/${'x'.repeat(16)}/${'x'.repeat(56)}`
/** Per root: chat folders launched this app run, kept even before their chat's record shows. */
const launchedThisRun = new Map<string, Set<string>>()
/** Per root: run folders this app run made and hasn't removed. */
const madeThisRun = new Map<string, Set<string>>()
/** Per root: the sweep in flight, or done (true) once the chat records were read. */
const sweeps = new Map<string, Promise<boolean> | true>()

const chatFolderName = (sessionId: string): string =>
  nativeChatScratchFolderName(sessionId).slice(0, 16)

const named = (map: Map<string, Set<string>>, root: string): Set<string> => {
  const names = map.get(root) ?? new Set<string>()
  map.set(root, names)
  return names
}

function removeFolder(path: string, logger?: StructuredAgentSessionLogger): Promise<void> {
  return rm(path, { recursive: true, force: true }).catch((error: unknown) =>
    logger?.warn('ACP agent temp folder not removed', { scope: 'acp-temp', path, error })
  )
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

/** Earlier runs' leftovers go: run folders, and chat folders whose chat no longer exists. A chat's
 *  folder stays while its chat does, whatever its agent is doing. Until the chat records open, chat
 *  folders stay and a later launch sweeps again. */
async function sweepEarlierRuns(root: string, logger?: StructuredAgentSessionLogger) {
  const listed = await readdir(root).then(
    (names) => names,
    (error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? [] : null)
  )
  if (!listed) {
    return false
  }
  const store = listed.some((name) => CHAT_FOLDER.test(name))
    ? peekOpenedAgentSessionRecordStore()
    : null
  const chats = store && new Set(store.listRecords().map((r) => chatFolderName(r.sessionId)))
  const gone = listed.filter(
    (name) =>
      !madeThisRun.get(root)?.has(name) &&
      !launchedThisRun.get(root)?.has(name) &&
      (!CHAT_FOLDER.test(name) || (chats !== null && !chats.has(name)))
  )
  await Promise.allSettled(gone.map((name) => removeFolder(join(root, name), logger)))
  return chats !== null || !listed.some((name) => CHAT_FOLDER.test(name))
}

function sweepRoot(root: string, logger?: StructuredAgentSessionLogger): Promise<boolean> {
  const done = sweeps.get(root)
  if (done) {
    return done === true ? Promise.resolve(true) : done
  }
  const attempt = sweepEarlierRuns(root, logger).then((swept) => {
    if (swept) {
      sweeps.set(root, true)
    } else {
      sweeps.delete(root)
    }
    return swept
  })
  sweeps.set(root, attempt)
  return attempt
}

/** A folder of one process's own, gone with it. */
function oneRunFolder(root: string, logger?: StructuredAgentSessionLogger) {
  const path = mkdtempSync(join(root, RUN_PREFIX))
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
  /** For a launch that never connects: a folder of its own goes. */
  discard: () => void
}

const tempEnv = (path: string) => ({ TMPDIR: path, TEMP: path, TMP: path })

/**
 * The launch's temp folder. A chat's (with `sessionId`) is its chat's: a reattached agent goes on in
 * it, and only a fresh spawn empties it. If emptying fails, or the host may have spawned an agent
 * for this launch already (an unanswered spawn), the direct spawn runs in a folder of its own.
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
  const dataRoot = join(deps.dataDirectory, 'acp-temp', deps.spec.agent)
  const root = acpTempRoot(dataRoot, deps.logger)
  const chat = sessionId === undefined ? null : chatFolderName(sessionId)
  if (chat !== null) {
    named(launchedThisRun, root).add(chat)
  }
  // Why: runs from before the /tmp root left their folders (about 1 GB each) in the data root.
  await Promise.all([...new Set([dataRoot, root])].map((at) => sweepRoot(at, deps.logger)))
  const own = await mkdir(root, { recursive: true })
    .then(() => (chat === null ? oneRunFolder(root, deps.logger) : null))
    .catch((error: unknown) => {
      throw launchPreparationFailure(error)
    })
  const chatPath = chat === null ? null : join(root, chat)
  let hostSpawned = false
  let connected = false
  return {
    env: tempEnv(own?.path ?? chatPath ?? root),
    beforeHostSpawn: async () => {
      if (chatPath !== null && sessionId !== undefined) {
        hostSpawned = true
        if (!emptyChatFolder(chatPath, sessionId)) {
          throw launchPreparationFailure(new Error('another chat holds this chat temp folder'))
        }
      }
    },
    discard: () => {
      if (!connected) {
        connected = true
        own?.remove()
      }
    },
    connect: (launch, options) => {
      connected = true
      let folder: { path: string; remove?: () => void } | null = own
      try {
        closedBeforeSpawn()
        // A relayed agent runs in what the host spawned it with; only a direct spawn prepares one.
        folder = options.relayed
          ? own
          : (own ?? directChatFolder(root, chatPath, hostSpawned, sessionId))
        const env = folder ? tempEnv(folder.path) : {}
        const connection = deps.connect({ ...launch, env: { ...launch.env, ...env } }, options)
        connection.onExit(() => folder?.remove?.())
        return connection
      } catch (error) {
        folder?.remove?.()
        throw error
      }
    }
  }
}

/** Names the chat a folder is for, so a hash shared with another chat is never emptied. */
const OWNER_FILE = '.orca-chat'

/** Empties the chat's folder for its fresh agent; false when another chat's name is on it. */
function emptyChatFolder(path: string, sessionId: string): boolean {
  let owner: string | null = null
  try {
    owner = readFileSync(join(path, OWNER_FILE), 'utf8')
  } catch {
    // None yet: a new folder, or one from before it was named.
  }
  if (owner !== null && owner !== sessionId) {
    return false
  }
  rmSync(path, { recursive: true, force: true })
  mkdirSync(path, { mode: 0o700 })
  writeFileSync(join(path, OWNER_FILE), sessionId, { mode: 0o600 })
  return true
}

/** The chat's folder emptied for a direct spawn, else a folder of the spawn's own. */
function directChatFolder(
  root: string,
  chatPath: string | null,
  hostSpawned: boolean,
  sessionId: string | undefined
): { path: string; remove?: () => void } {
  if (chatPath !== null && sessionId !== undefined && !hostSpawned) {
    try {
      if (emptyChatFolder(chatPath, sessionId)) {
        return { path: chatPath }
      }
    } catch {
      // A file still held open (Windows) keeps the folder; this spawn gets one of its own.
    }
  }
  return oneRunFolder(root)
}
