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
import { acpKeptLaunchTemp } from '../process/acp-kept-launch-permission'
import { providerRelayRoute } from '../../provider-relay/provider-relay-route'

const wipes = new Map<string, Promise<void>>()
/** A chat's run folders start with this much of its scratch folder name, then `-`. */
const CHAT_TAG_CHARS = 10
const UNTAGGED = 'run'
// Why: agent children bind sockets under TMPDIR; reported MCP proxy names run 43-46 bytes.
const SOCKET_UNDER_RUN_FOLDER = `/${'x'.repeat(CHAT_TAG_CHARS)}-xxxxxx/${'x'.repeat(56)}`
/** Per root: run folders this app run made and hasn't removed, by name. */
const madeThisRun = new Map<string, Set<string>>()
/** Per root and chat tag: earlier runs' folders a clear kept for a chat its host may still run. */
const keptEarlier = new Map<string, Map<string, Set<string>>>()
/** Per root: the clear in flight, or done (true) once every chat's run was known. */
const clears = new Map<string, Promise<boolean> | true>()

const chatTag = (sessionId: string): string =>
  nativeChatScratchFolderName(sessionId).slice(0, CHAT_TAG_CHARS)
const tagOf = (name: string): string | null =>
  name.charAt(CHAT_TAG_CHARS) === '-' ? name.slice(0, CHAT_TAG_CHARS) : null

function removeRunFolder(
  root: string,
  name: string,
  logger?: StructuredAgentSessionLogger
): Promise<void> {
  return removeFolder(join(root, name), logger).finally(() => madeThisRun.get(root)?.delete(name))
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

/** Earlier runs' folders go, except a chat's whose relayed run may still go (its kept agent uses
 *  it) and this run's. Until the chat records open, the relay route is installed and the root reads,
 *  every chat's folder stays and a later launch clears again. */
async function clearEarlierRuns(root: string, logger?: StructuredAgentSessionLogger) {
  const listed = await readdir(root).then(
    (names) => names,
    (error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? [] : null)
  )
  if (!listed) {
    return false
  }
  const tags = new Set(listed.flatMap((name) => tagOf(name) ?? []))
  // The route is installed before any chat launches; without one (Windows, serve) nothing is kept.
  const live =
    tags.size === 0 || providerRelayRoute() === null
      ? new Set<string>()
      : await liveRelayedChats(tags, chatTag)
  const known = live !== null
  const made = madeThisRun.get(root)
  const kept = new Map<string, Set<string>>()
  const gone: string[] = []
  for (const name of listed) {
    const tag = tagOf(name)
    if (made?.has(name)) {
      continue
    }
    if (tag === null || (known && !live.has(tag))) {
      gone.push(name)
    } else {
      kept.set(tag, (kept.get(tag) ?? new Set()).add(name))
    }
  }
  keptEarlier.set(root, kept)
  await Promise.allSettled(gone.map((name) => removeFolder(join(root, name), logger)))
  return known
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
    const tag = sessionId === undefined ? UNTAGGED : chatTag(sessionId)
    const name = `${tag}-${randomBytes(3).toString('hex')}`
    if (made.has(name)) {
      continue
    }
    made.add(name)
    try {
      await mkdir(join(root, name), { mode: 0o700 })
      return name
    } catch (error) {
      made.delete(name)
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
        throw error
      }
    }
  }
}

/** The kept agent's own folder as its note names it, when it is one of this chat's. */
function keptFolderOf(sessionId: string, note: string | undefined): string | null {
  const name = acpKeptLaunchTemp(note)
  return name !== null && new RegExp(`^${chatTag(sessionId)}-[0-9a-f]{6}$`).test(name) ? name : null
}

/** The chat's earlier folders a clear kept, but `except` (the one its kept agent still runs in). */
function removeKeptEarlier(
  root: string,
  sessionId: string,
  except: string | null,
  logger?: StructuredAgentSessionLogger
): void {
  const tag = chatTag(sessionId)
  const names = keptEarlier.get(root)?.get(tag)
  for (const name of names ?? []) {
    if (name !== except) {
      names?.delete(name)
      void removeFolder(join(root, name), logger)
    }
  }
}

export type AcpPrivateTemp<Connection> = {
  /** The run folder as TMPDIR, TEMP and TMP, for a spawn that doesn't go through `connect`. */
  env: Record<string, string>
  connect: ConnectAcpAgent<Connection>
  /** For a launch that never connects: its folder goes. */
  discard: () => void
}

/**
 * Isolates each agent process in a new folder, removed when the process is proven to have exited.
 * A chat's agent the terminal host keeps runs on in its folder, which its launch note names; one
 * reattached here keeps that folder until it exits, and this launch's goes at once.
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
  // Why: runs from before the /tmp root left their folders (about 1 GB each) in the data root.
  await Promise.all([...new Set([dataRoot, root])].map(async (at) => clearRoot(at, deps.logger)))
  const name = await makeRunFolder(root, sessionId).catch((error: unknown) => {
    throw launchPreparationFailure(error)
  })
  const path = join(root, name)
  let connected = false
  const remove = () => void removeRunFolder(root, name, deps.logger)
  const env = { TMPDIR: path, TEMP: path, TMP: path }
  return {
    env,
    discard: () => {
      if (!connected) {
        connected = true
        remove()
      }
    },
    connect: (launch, options) => {
      connected = true
      const relayed = options.relayed
      // The reattached kept agent's chat, and its own folder from the note its spawn left (null: a
      // build that didn't say).
      const keptChat = relayed?.reattached === true ? sessionId : undefined
      const kept = keptChat ? keptFolderOf(keptChat, relayed?.child.attachResult?.launchNote) : null
      try {
        closedBeforeSpawn()
        const connection = deps.connect({ ...launch, env: { ...launch.env, ...env } }, options)
        if (keptChat !== undefined) {
          remove()
          if (kept !== null) {
            removeKeptEarlier(root, keptChat, kept, deps.logger)
          }
        } else if (sessionId !== undefined) {
          // A fresh agent spawns only once the chat's last one is gone, so its folders go too.
          removeKeptEarlier(root, sessionId, null, deps.logger)
        }
        connection.onExit((exit) => {
          // An exit the host couldn't prove leaves the folder to a later run's clear.
          if (exit.outcomeLost) {
            return
          }
          if (keptChat === undefined) {
            remove()
            return
          }
          removeKeptEarlier(root, keptChat, null, deps.logger)
          if (kept !== null) {
            void removeRunFolder(root, kept, deps.logger)
          }
        })
        return connection
      } catch (error) {
        // An agent the host already spawned for this launch may outlive a failed close: its
        // folder is left to a later run's clear.
        if (!relayed) {
          remove()
        }
        throw error
      }
    }
  }
}
