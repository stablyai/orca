// A chat's agent may outlive Orca under the terminal host, so its temp folder is named for the chat
// and kept while that run may still go; every other earlier run's folder is cleared.

import { createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { unixSocketPathFits } from '../../../shared/network/unix-socket-path-limit'
import { ensureOwnedPrivateDir } from '../../daemon/endpoint/publication/daemon-socket-endpoint-path'
import { launchPreparationFailure } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { AcpStructuredConnection, ConnectAcpAgent } from '../process/acp-structured-connection'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { nativeChatScratchFolderName } from '../../native-chat/conversation-files/native-chat-scratch-folder'
import { liveRelayedChats } from './acp-instructions-earlier-runs'

const wipes = new Map<string, Promise<void>>()
/** A chat's run folders start with this much of its scratch folder name, then `-`. */
const CHAT_TAG_CHARS = 12
const UNTAGGED = 'run'
// Why: agent children bind sockets under TMPDIR; reported MCP proxy names run 43-46 bytes.
const SOCKET_UNDER_RUN_FOLDER = `/${'x'.repeat(CHAT_TAG_CHARS)}-${'x'.repeat(8)}/${'x'.repeat(56)}`
/** Per root: run folders this app run made, by name; never cleared while it runs. */
const madeThisRun = new Map<string, Set<string>>()
/** Per root: the clear in flight, or done (true) once every chat's run was known. */
const clears = new Map<string, Promise<boolean> | true>()

const chatTag = (sessionId: string): string =>
  nativeChatScratchFolderName(sessionId).slice(0, CHAT_TAG_CHARS)
const tagOf = (name: string): string | null =>
  name.charAt(CHAT_TAG_CHARS) === '-' ? name.slice(0, CHAT_TAG_CHARS) : null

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

/** Earlier runs' folders go, except a chat's whose relayed run may still go (its kept agent uses
 *  it) and this run's. Until the chat records open, every chat's folder stays and a later launch
 *  clears again. */
async function clearEarlierRuns(root: string, logger?: StructuredAgentSessionLogger) {
  const listed = await readdir(root).catch(() => [])
  const live = await liveRelayedChats(new Set(listed.flatMap((name) => tagOf(name) ?? [])), chatTag)
  const made = madeThisRun.get(root)
  const gone = listed.filter((name) => {
    const tag = tagOf(name)
    return !made?.has(name) && (tag === null || (live !== null && !live.has(tag)))
  })
  await Promise.allSettled(gone.map((name) => removeFolder(join(root, name), logger)))
  return live !== null
}

function clearRoot(root: string, logger?: StructuredAgentSessionLogger): Promise<boolean> | true {
  let clear = clears.get(root)
  if (!clear) {
    const attempt = clearEarlierRuns(root, logger).then((done) => {
      if (done) {
        clears.set(root, true)
      } else {
        clears.delete(root)
      }
      return done
    })
    clears.set(root, attempt)
    clear = attempt
  }
  return clear
}

/** A new run folder, named for its chat when it has one; listed as this run's before it exists. */
async function makeRunFolder(root: string, sessionId: string | undefined) {
  await mkdir(root, { recursive: true })
  const made = madeThisRun.get(root) ?? new Set<string>()
  madeThisRun.set(root, made)
  for (;;) {
    const name = `${sessionId === undefined ? UNTAGGED : chatTag(sessionId)}-${randomBytes(4).toString('hex')}`
    made.add(name)
    try {
      await mkdir(join(root, name), { mode: 0o700 })
      return name
    } catch (error) {
      made.delete(name)
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error
      }
    }
  }
}

/** The chat's folders from earlier runs: its kept agent ended here, so nothing reads them now. */
async function removeEarlierChatFolders(
  root: string,
  sessionId: string,
  logger?: StructuredAgentSessionLogger
): Promise<void> {
  const tag = chatTag(sessionId)
  const made = madeThisRun.get(root)
  const listed = await readdir(root).catch(() => [])
  await Promise.allSettled(
    listed
      .filter((name) => tagOf(name) === tag && !made?.has(name))
      .map((name) => removeFolder(join(root, name), logger))
  )
}

export type AcpPrivateTemp<Connection> = {
  /** The run folder as TMPDIR, TEMP and TMP, for a spawn that doesn't go through `connect`. */
  env: Record<string, string>
  connect: ConnectAcpAgent<Connection>
}

/**
 * Isolates each agent process in a new folder, removed when the process exits. A chat's agent the
 * terminal host keeps runs on in its folder; one reattached here uses the folder it started with,
 * so this launch's goes at once and that one when the agent exits.
 */
export async function acpPrivateTempConnect<
  Connection extends Pick<AcpStructuredConnection, 'onExit'> = AcpStructuredConnection
>(
  deps: Pick<AcpStructuredSessionAdapterDeps, 'spec' | 'dataDirectory' | 'logger'> & {
    connect: ConnectAcpAgent<Connection>
  },
  closedBeforeSpawn: () => void,
  /** The chat a structured launch is for; a task or listing has none, and never outlives Orca. */
  sessionId?: string
): Promise<AcpPrivateTemp<Connection>> {
  const dataRoot = join(deps.dataDirectory, 'acp-temp', deps.spec.agent)
  const root = acpTempRoot(dataRoot, deps.logger)
  // Why: runs from before the /tmp root left their folders (about 1 GB each) in the data root.
  await Promise.all([...new Set([dataRoot, root])].map((at) => clearRoot(at, deps.logger)))
  const name = await makeRunFolder(root, sessionId).catch((error: unknown) => {
    throw launchPreparationFailure(error)
  })
  const path = join(root, name)
  const remove = () => removeFolder(path, deps.logger)
  const env = { TMPDIR: path, TEMP: path, TMP: path }
  return {
    env,
    connect: (launch, options) => {
      const reattached = options.relayed?.reattached === true
      try {
        closedBeforeSpawn()
        const connection = deps.connect({ ...launch, env: { ...launch.env, ...env } }, options)
        if (reattached) {
          void remove()
        }
        connection.onExit(() => {
          void (reattached && sessionId !== undefined
            ? removeEarlierChatFolders(root, sessionId, deps.logger)
            : remove())
        })
        return connection
      } catch (error) {
        void remove()
        throw error
      }
    }
  }
}
