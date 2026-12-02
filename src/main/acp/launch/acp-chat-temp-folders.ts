// A chat's temp folder: which launches of this app run hold it, its owner file, and the background
// sweep that removes earlier runs' folders once no terminal host runs their agent.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { nativeChatScratchFolderName } from '../../native-chat/conversation-files/native-chat-scratch-folder'
import {
  providerRelayRunningChats,
  providerRelayRunningRelays,
  type RunningChatAsk
} from '../../provider-relay/provider-relay-running-chats'
import { KeptProviderRelayUnreachableError } from '../../provider-relay/provider-relay-kept-rebind'
import { emptyOrSetAside, removeFolder } from './acp-temp-folder-removal'

export const CHAT_FOLDER = /^[0-9a-f]{16}$/
export const RUN_PREFIX = 'run-'
/** Bounded chunk of unreadable `.orca-chat` folders retried per sweep in round-robin order. */
export const UNREADABLE_RETRY_BATCH = 64

export type Folder = { path: string; remove: () => void }

export function listRoot(root: string): Promise<string[] | null> {
  return readdir(root).then(
    (names) => names,
    (error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? [] : null)
  )
}

/** Per root: chat folders with a launch of this app run still live (counted), which no sweep
 *  removes; a lost agent's chat counts no more, so a later sweep asks the daemons about it. */
const liveLaunches = new Map<string, Map<string, number>>()
const liveLaunch = (root: string, name: string): boolean =>
  (liveLaunches.get(root)?.get(name) ?? 0) > 0

export function countLaunch(root: string, name: string, delta: 1 | -1): void {
  const counts = liveLaunches.get(root) ?? new Map<string, number>()
  liveLaunches.set(root, counts)
  const count = (counts.get(name) ?? 0) + delta
  if (count > 0) {
    counts.set(name, count)
  } else {
    counts.delete(name)
  }
}

/** Per root: its chat folders' sweep, in flight or done (true). */
const chatSweeps = new Map<string, Promise<void> | true>()
/** Per root: when a chat folders' sweep may run again after one that couldn't finish, or after a
 *  launch left a folder behind. */
const chatSweepNext = new Map<string, number>()
// Why: an earlier run's agent left running keeps a sweep from finishing; each one lists every daemon.
const CHAT_RESWEEP_MS = 5 * 60_000
/** Per chat folder: its removal under way, which a fresh spawn of that chat waits for. */
const removingChat = new Map<string, Promise<void>>()
/** Per chat folder: serialized owner/empty/remove queue and monotonic generation fence so delayed
 *  `recordChatFolderRelay` writes from an earlier launch can never overwrite a newer launch's owner. */
const folderOps = new Map<string, Promise<void>>()
const folderGeneration = new Map<string, number>()

function bumpFolderGeneration(path: string): number {
  const next = (folderGeneration.get(path) ?? 0) + 1
  folderGeneration.set(path, next)
  return next
}

function serializeFolderOp<T>(path: string, task: () => Promise<T>): Promise<T> {
  const prev = folderOps.get(path) ?? Promise.resolve()
  const run = prev.catch(() => {}).then(task)
  const tail = run.then(
    () => undefined,
    () => undefined
  )
  folderOps.set(path, tail)
  void tail.finally(() => {
    if (folderOps.get(path) === tail) {
      folderOps.delete(path)
    }
  })
  return run
}

export const chatFolderName = (sessionId: string): string =>
  nativeChatScratchFolderName(sessionId).slice(0, 16)

/** Per root: chat folders left from an earlier run or by a launch of this one, by the chat (and
 *  its agent's relay, once known) each names (null: none, so it never got as far as a spawn), until
 *  each is proven unkept and goes. */
const chatWaiting = new Map<string, Map<string, RunningChatAsk | null>>()
/** Roots whose initial `listRoot` has already succeeded; later sweeps never re-read the directory. */
const scannedRoots = new Set<string>()
/** Per root: insertion-ordered 16-hex folders whose `.orca-chat` failed to read (no silent cap). */
const unreadableOwners = new Map<string, Set<string>>()

const waitingOf = (root: string): Map<string, RunningChatAsk | null> => {
  const waiting = chatWaiting.get(root) ?? new Map<string, RunningChatAsk | null>()
  chatWaiting.set(root, waiting)
  return waiting
}

const unreadableOf = (root: string): Set<string> => {
  const unreadable = unreadableOwners.get(root) ?? new Set<string>()
  unreadableOwners.set(root, unreadable)
  return unreadable
}

async function folderExists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    (error: unknown) => !isDefinitiveAbsence(error)
  )
}

/** Chat folders whose agent no terminal host runs now go (a chat's agent kept through a restart
 *  goes on in its folder), each removal one its chat's next spawn waits for. The root is listed
 *  once; any folder whose owner failed to read is retried in bounded round-robin chunks on later
 *  sweeps without dropping entries. */
async function sweepChatFolders(root: string, logger?: StructuredAgentSessionLogger) {
  const waiting = waitingOf(root)
  if (!scannedRoots.has(root)) {
    const chats = (await listRoot(root))?.filter((name) => CHAT_FOLDER.test(name))
    if (!chats) {
      return false
    }
    scannedRoots.add(root)
    for (const name of chats) {
      if (!liveLaunch(root, name) && !waiting.has(name)) {
        const owner = await readOwner(join(root, name)).catch(() => undefined)
        if (owner === undefined) {
          unreadableOf(root).add(name)
        } else {
          waiting.set(name, owner)
        }
      }
    }
  } else {
    const unreadable = unreadableOwners.get(root)
    if (unreadable && unreadable.size > 0) {
      const batch: string[] = []
      for (const name of unreadable) {
        batch.push(name)
        if (batch.length >= UNREADABLE_RETRY_BATCH) {
          break
        }
      }
      for (const name of batch) {
        unreadable.delete(name)
        if (liveLaunch(root, name) || waiting.has(name)) {
          continue
        }
        const folderPath = join(root, name)
        const owner = await readOwner(folderPath).catch(() => undefined)
        if (owner === undefined) {
          // Rotate still-unreadable folders to the back for fair round-robin retry.
          unreadable.add(name)
        } else if (owner !== null || (await folderExists(folderPath))) {
          waiting.set(name, owner)
        }
      }
      if (unreadable.size === 0) {
        unreadableOwners.delete(root)
      }
    }
  }
  // A launch under way owns its folder again; its end puts it back here if it's left behind.
  const asked = [...waiting].filter(([name]) => {
    const live = liveLaunch(root, name)
    if (live) {
      waiting.delete(name)
    }
    return !live
  })
  const hasUnreadable = (unreadableOwners.get(root)?.size ?? 0) > 0
  if (asked.length === 0) {
    return waiting.size === 0 && !hasUnreadable
  }
  const running = await providerRelayRunningRelays(
    asked.flatMap(([, owner]) => (owner === null ? [] : [owner]))
  )
  if (!running) {
    return false
  }
  // Adopt/persist a relay ID only from real spawned relays (`relaysByChat`), never from preparing reservations.
  for (const [name, owner] of asked) {
    const relays = owner && !owner.relayId ? running.relaysByChat.get(owner.chatKey) : undefined
    if (owner && relays?.length === 1) {
      waiting.set(name, { chatKey: owner.chatKey, relayId: relays[0] })
      void recordChatFolderRelay(join(root, name), owner.chatKey, relays[0], true).catch(() => {})
    }
  }
  // One removal at a time: a background sweep never floods the disk.
  for (const [name, owner] of asked) {
    if (
      (owner !== null &&
        (running.relaysByChat.has(owner.chatKey) || running.reservedChats.has(owner.chatKey))) ||
      liveLaunch(root, name)
    ) {
      continue
    }
    waiting.delete(name)
    chatFolder(join(root, name), logger).remove()
    await removingChat.get(join(root, name))
  }
  // An earlier run's agent still running (or unreadable folders awaiting retry) keeps sweeps active.
  return waiting.size === 0 && (unreadableOwners.get(root)?.size ?? 0) === 0
}

/** Sweeps a root's chat folders in the background until one sweep finishes with nothing left to
 *  ask about; one that couldn't waits CHAT_RESWEEP_MS before a launch tries again. */
export function sweepChatFoldersSoon(root: string, logger?: StructuredAgentSessionLogger): void {
  if (chatSweeps.has(root) || Date.now() < (chatSweepNext.get(root) ?? 0)) {
    return
  }
  const attempt = sweepChatFolders(root, logger)
    .catch(() => false)
    .then((swept) => {
      // A launch may have left a folder in the gap since the sweep's own check.
      if (
        swept &&
        scannedRoots.has(root) &&
        waitingOf(root).size === 0 &&
        (unreadableOwners.get(root)?.size ?? 0) === 0
      ) {
        chatSweeps.set(root, true)
        return
      }
      chatSweeps.delete(root)
      chatSweepNext.set(root, Date.now() + CHAT_RESWEEP_MS)
    })
  chatSweeps.set(root, attempt)
}

/** Names the chat a folder is for, so a hash shared with another chat is never emptied, and on its
 *  second line the relay its agent runs as, so a sweep asks the daemons about that relay alone. */
const OWNER_FILE = '.orca-chat'

/** Replaces the owner file whole: a kill mid-write leaves the old owner, never an empty one that
 *  a sweep would take for a folder no agent runs in. */
async function writeOwner(path: string, owner: string): Promise<void> {
  const staged = join(path, `${OWNER_FILE}.${randomUUID()}`)
  await writeFile(staged, owner, { mode: 0o600 })
  await rename(staged, join(path, OWNER_FILE))
}

async function readOwner(path: string): Promise<RunningChatAsk | null> {
  const owner = await readFile(join(path, OWNER_FILE), 'utf8').catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
  const [chatKey, relayId] = owner?.split('\n') ?? []
  return chatKey ? { chatKey, ...(relayId ? { relayId } : {}) } : null
}

/** The chat's agent runs as `relayId` under a terminal host. `adopt`: only onto an owner that names
 *  no relay yet, so a launch's own record is never replaced by what a sweep learned. */
export function recordChatFolderRelay(
  path: string,
  sessionId: string,
  relayId: string,
  adopt = false
): Promise<void> {
  const capturedGen = folderGeneration.get(path) ?? 0
  return serializeFolderOp(path, async () => {
    if ((folderGeneration.get(path) ?? 0) !== capturedGen) {
      return
    }
    const owner = await readOwner(path)
    if ((folderGeneration.get(path) ?? 0) !== capturedGen) {
      return
    }
    if (owner?.chatKey === sessionId && owner.relayId !== relayId && !(adopt && owner.relayId)) {
      await writeOwner(path, `${sessionId}\n${relayId}`)
    }
  })
}

/** Empties the chat's folder for its fresh agent; false when another chat's name is on it. */
export async function emptyChatFolder(path: string, sessionId: string): Promise<boolean> {
  // Bump generation immediately so any delayed owner write from a prior launch is fenced off.
  bumpFolderGeneration(path)
  return serializeFolderOp(path, async () => {
    // Its name is this chat's hash, so an unreadable owner is treated as this chat's unplaced owner
    // (fail closed against all daemons) rather than as absent.
    const owner = await readOwner(path).catch((): RunningChatAsk => ({ chatKey: sessionId }))
    if (owner !== null && owner.chatKey !== sessionId) {
      return false
    }
    // A leftover owner for this chat means its prior run never proved an exit (e.g. crash before
    // placement): confirm every daemon generation reports no live relay before emptying its folder.
    // Recorded relayIds still query O(1) by relayId on each daemon while failing closed if any
    // daemon generation is unreachable.
    if (owner !== null) {
      const running = await providerRelayRunningChats([owner])
      if (running === null || running.has(sessionId)) {
        throw new KeptProviderRelayUnreachableError(sessionId)
      }
    }
    await emptyOrSetAside(path, RUN_PREFIX)
    await mkdir(path, { mode: 0o700 })
    await writeOwner(path, sessionId)
    return true
  })
}

/** The chat's folder, gone once its agent's exit is proven; its chat's next spawn waits for that. */
export function chatFolder(path: string, logger?: StructuredAgentSessionLogger): Folder {
  return {
    path,
    remove: () => {
      bumpFolderGeneration(path)
      const removal = serializeFolderOp(path, () => removeFolder(path, logger)).finally(() => {
        if (removingChat.get(path) === removal) {
          removingChat.delete(path)
        }
      })
      removingChat.set(path, removal)
    }
  }
}

/** A launch ended and left its chat's folder (its agent lost, or never reached): a later sweep
 *  asks the daemons about it, no sooner than any other. */
export function chatFolderLeftBehind(root: string, chat: string, owner: RunningChatAsk): void {
  waitingOf(root).set(chat, owner)
  if (chatSweeps.get(root) === true) {
    chatSweeps.delete(root)
    chatSweepNext.set(root, Math.max(chatSweepNext.get(root) ?? 0, Date.now() + CHAT_RESWEEP_MS))
  }
}
