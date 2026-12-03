// A chat's disposable build and test data: removed with the chat, or entry by entry once idle.
// Node builtins only: the reclaim script loads this file without a bundler.

import type { Dirent } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  temporaryEntryKeptBy,
  temporaryScanBudget,
  parkTemporaryEntry,
  temporaryDirectoryEntries,
  type TemporaryScanBudget
} from './native-chat-temporary-entry-state.ts'
import {
  finishTemporaryPark,
  inspectTemporaryParks,
  type TemporaryRetainedPark
} from './native-chat-temporary-park-records.ts'
import {
  chatTemporaryRoot,
  ownedByOrca,
  CHAT_FOLDER_NAME,
  OWNER_MARKER
} from './native-chat-temporary-folder.ts'
export { chatTemporaryRoot, prepareChatTemporaryFolder } from './native-chat-temporary-folder.ts'
import { temporaryGeneratedOutputs } from './native-chat-temporary-generated-outputs.ts'

// Holds the folder's own name: a folder without it was not made by Orca and is never removed.
const GIT_DIRECTORY = '.git'
export const CHAT_TEMPORARY_RETENTION_MS = 7 * 24 * 60 * 60_000
const MAX_REMOVALS_PER_RUN = 200

export type ChatTemporaryEntry = {
  path: string
  reason:
    | 'idle'
    | 'chat-removed'
    | 'recent'
    | 'git'
    | 'unreadable'
    | 'generated-output'
    | 'active'
    | 'unverified'
  sessionKey?: string
  checkoutPath?: string
}

export type ChatTemporaryOptions = {
  now?: number
  signal?: AbortSignal
  onIncomplete?: () => void
  discardGeneratedOutputs?: boolean
  canRemoveSession?: (
    sessionKey: string,
    currentPath?: string
  ) => boolean | null | Promise<boolean | null>
  isGeneratedOutput?: (checkoutPath: string, outputPath: string) => Promise<boolean>
  /** Folder names of retained chats; null means the roster cannot be trusted. */
  listHeld?: () => ReadonlySet<string> | null
  /** Kept between sweeps so a large entry found worth keeping is not walked again before its
   *  verdict can expire. */
  recentUntil?: Map<string, number>
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

async function listDirectory(path: string, budget: TemporaryScanBudget): Promise<Dirent[]> {
  try {
    // Never list through a symlink: its target is not ours to age.
    return await temporaryDirectoryEntries(path, budget)
  } catch (error) {
    if (hasCode(error, 'ENOENT')) {
      return []
    }
    throw error
  }
}

async function entryReason(
  path: string,
  now: number,
  recentUntil: Map<string, number> | undefined,
  budget: TemporaryScanBudget
): Promise<ChatTemporaryEntry['reason']> {
  if ((recentUntil?.get(path) ?? 0) > now) {
    return 'recent'
  }
  try {
    const kept = await temporaryEntryKeptBy(path, now - CHAT_TEMPORARY_RETENTION_MS, budget)
    if (kept === null) {
      return 'idle'
    }
    if (kept === 'recovery') {
      budget.incomplete()
      return 'unreadable'
    }
    // Git data is checked again after a retention period, in case the checkout was deleted.
    recentUntil?.set(path, (kept === 'git' ? now : kept) + CHAT_TEMPORARY_RETENTION_MS)
    return kept === 'git' ? 'git' : 'recent'
  } catch {
    return 'unreadable'
  }
}

async function* scanChatTemporaryStorage(
  stateDirectory: string,
  options: ChatTemporaryOptions,
  isStopped: () => boolean
): AsyncGenerator<ChatTemporaryEntry> {
  const { now = Date.now(), listHeld, recentUntil } = options
  const budget = temporaryScanBudget(isStopped, options.signal, options.onIncomplete)
  const root = chatTemporaryRoot(stateDirectory)
  const chats = await listDirectory(root, budget)
  // List folders first: each was created after its chat record, so the later roster includes it.
  const held = chats.length > 0 ? (listHeld?.() ?? null) : null
  const seen = new Set<string>()
  for (const chat of chats) {
    await budget.check()
    if (isStopped()) {
      return
    }
    // Dirents describe the entry itself, so a symlinked chat folder is never entered.
    if (!chat.isDirectory() || !CHAT_FOLDER_NAME.test(chat.name)) {
      continue
    }
    const folder = join(root, chat.name)
    if (!(await ownedByOrca(folder, chat.name))) {
      continue
    }
    const sessionAllowed = await options.canRemoveSession?.(chat.name)
    if (sessionAllowed !== true) {
      if (sessionAllowed == null) {
        options.onIncomplete?.()
      }
      yield {
        path: folder,
        reason: sessionAllowed === false ? 'active' : 'unverified',
        sessionKey: chat.name
      }
      continue
    }
    if (held && !held.has(chat.name)) {
      if ((await temporaryEntryKeptBy(folder, Infinity, budget)) === null) {
        yield { path: folder, reason: 'chat-removed', sessionKey: chat.name }
        continue
      }
    }
    let entries: Dirent[]
    try {
      entries = await listDirectory(folder, budget)
    } catch {
      yield { path: folder, reason: 'unreadable' }
      continue
    }
    // A checkout made in the folder itself owns every entry beside it.
    const names = new Set(entries.map((entry) => entry.name))
    const bare =
      names.has('HEAD') && names.has('objects') && (names.has('refs') || names.has('config'))
    const checkout = bare || entries.some((entry) => entry.name.toLowerCase() === GIT_DIRECTORY)
    for (const entry of entries) {
      if (isStopped()) {
        return
      }
      if (entry.name === OWNER_MARKER || entry.name.startsWith('.orca-removing-')) {
        continue
      }
      const path = join(folder, entry.name)
      seen.add(path)
      const reason = checkout ? 'git' : await entryReason(path, now, recentUntil, budget)
      yield { path, reason, sessionKey: chat.name }
      if (
        !bare &&
        options.discardGeneratedOutputs &&
        options.isGeneratedOutput &&
        (await options.canRemoveSession?.(chat.name)) === true
      ) {
        const outputs = await temporaryGeneratedOutputs(
          checkout ? folder : path,
          budget,
          options.isGeneratedOutput
        )
        for (const output of outputs) {
          if (
            (await temporaryEntryKeptBy(output.path, now - CHAT_TEMPORARY_RETENTION_MS, budget)) ===
            null
          ) {
            yield { ...output, reason: 'generated-output', sessionKey: chat.name }
          }
        }
        if (checkout) {
          break
        }
      }
    }
  }
  for (const path of recentUntil?.keys() ?? []) {
    if (!seen.has(path)) {
      recentUntil?.delete(path)
    }
  }
}

/** What a sweep would do now, without removing anything. */
export async function inspectChatTemporaryStorage(
  stateDirectory: string,
  options: ChatTemporaryOptions = {},
  isStopped: () => boolean = () => false
): Promise<ChatTemporaryEntry[]> {
  const rows: ChatTemporaryEntry[] = []
  try {
    for await (const row of scanChatTemporaryStorage(stateDirectory, options, isStopped)) {
      rows.push(row)
      if (rows.length >= 1_000) {
        options.onIncomplete?.()
        break
      }
    }
  } catch {
    options.onIncomplete?.()
  }
  return rows
}

/** Git data keeps an entry; size and file count never do: this folder is disposable by contract. */
export async function sweepChatTemporaryStorage(
  stateDirectory: string,
  options: ChatTemporaryOptions = {},
  isStopped: () => boolean = () => false
): Promise<{ removed: number; failed: number }> {
  const result = { removed: 0, failed: 0 }
  const now = options.now ?? Date.now()
  const budget = temporaryScanBudget(isStopped, options.signal, options.onIncomplete)
  const scan = scanChatTemporaryStorage(stateDirectory, { ...options, now }, isStopped)
  try {
    for await (const entry of scan) {
      if (result.removed + result.failed >= MAX_REMOVALS_PER_RUN) {
        break
      }
      if (
        entry.reason !== 'idle' &&
        entry.reason !== 'chat-removed' &&
        entry.reason !== 'generated-output'
      ) {
        continue
      }
      try {
        const allowed = async (parkedPath?: string): Promise<boolean> => {
          if (isStopped() || options.signal?.aborted) {
            return false
          }
          const session = entry.sessionKey
          if (
            !session ||
            !(await ownedByOrca(
              parkedPath && entry.path === join(chatTemporaryRoot(stateDirectory), session)
                ? parkedPath
                : join(chatTemporaryRoot(stateDirectory), session),
              session
            ))
          ) {
            return false
          }
          if ((await options.canRemoveSession?.(session, parkedPath ?? entry.path)) !== true) {
            return false
          }
          if (entry.reason === 'chat-removed') {
            const held = options.listHeld?.()
            if (!held || held.has(session)) {
              return false
            }
          }
          return (
            entry.reason !== 'generated-output' ||
            Boolean(
              options.discardGeneratedOutputs &&
              entry.checkoutPath &&
              (await options.isGeneratedOutput?.(entry.checkoutPath, entry.path))
            )
          )
        }
        const target = await parkTemporaryEntry(
          chatTemporaryRoot(stateDirectory),
          entry.path,
          entry.reason === 'chat-removed' ? now : now - CHAT_TEMPORARY_RETENTION_MS,
          budget,
          allowed
        )
        if (target !== null) {
          await rm(target, { recursive: true, force: true })
          await finishTemporaryPark(target)
          result.removed += 1
        }
      } catch {
        result.failed += 1
      }
    }
  } catch {
    options.onIncomplete?.()
  }
  return result
}

export function inspectChatTemporaryParks(
  stateDirectory: string,
  options: ChatTemporaryOptions = {},
  restore = false
): Promise<TemporaryRetainedPark[]> {
  return inspectTemporaryParks(
    chatTemporaryRoot(stateDirectory),
    temporaryScanBudget(() => false, options.signal, options.onIncomplete),
    (key, candidateFolder) =>
      ownedByOrca(candidateFolder ?? join(chatTemporaryRoot(stateDirectory), key), key),
    restore
  )
}
