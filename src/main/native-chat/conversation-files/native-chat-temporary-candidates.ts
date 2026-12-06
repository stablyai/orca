// Node builtins only: the reclaim script loads this file without a bundler.
import type { Dirent } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  temporaryEntryKeptBy,
  temporaryScanBudget,
  temporaryDirectoryEntries,
  type TemporaryScanBudget
} from './native-chat-temporary-entry-state.ts'
import {
  chatTemporaryRoot,
  ownedByOrca,
  CHAT_FOLDER_NAME,
  OWNER_MARKER
} from './native-chat-temporary-folder.ts'
import { temporaryGeneratedOutputs } from './native-chat-temporary-generated-outputs.ts'
import { nativeChatScratchRootFor } from './native-chat-scratch-folder.ts'

const GIT_DIRECTORY = '.git'
import { CHAT_TEMPORARY_RETENTION_MS } from './native-chat-temporary-expiry.ts'
export { CHAT_TEMPORARY_RETENTION_MS } from './native-chat-temporary-expiry.ts'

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
  generatedOutputs?: { path: string; checkoutPath: string }[]
}

export type ChatTemporaryOptions = {
  now?: number
  signal?: AbortSignal
  onIncomplete?: () => void
  discardGeneratedOutputs?: boolean
  expireGitSandboxes?: boolean
  retentionMs?: number
  scope?: 'temporary' | 'scratch-generated'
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

export function storageRoot(stateDirectory: string, options: ChatTemporaryOptions): string {
  return options.scope === 'scratch-generated'
    ? nativeChatScratchRootFor(stateDirectory)
    : chatTemporaryRoot(stateDirectory)
}

export async function ownsFolder(
  folder: string,
  name: string,
  options: ChatTemporaryOptions
): Promise<boolean> {
  if (options.scope !== 'scratch-generated') {
    return ownedByOrca(folder, name)
  }
  const info = await lstat(folder).catch(() => null)
  return info?.isDirectory() === true && !info.isSymbolicLink()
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
  budget: TemporaryScanBudget,
  options: ChatTemporaryOptions,
  generatedRoots?: ReadonlySet<string>
): Promise<ChatTemporaryEntry['reason']> {
  if ((recentUntil?.get(path) ?? 0) > now) {
    return 'recent'
  }
  try {
    const kept = await temporaryEntryKeptBy(
      path,
      now - (options.retentionMs ?? CHAT_TEMPORARY_RETENTION_MS),
      budget,
      false,
      { retainGit: options.expireGitSandboxes !== true, generatedRoots }
    )
    if (kept === null) {
      return 'idle'
    }
    if (kept === 'recovery') {
      budget.incomplete()
      return 'unreadable'
    }
    recentUntil?.set(
      path,
      (kept === 'git' ? now : kept) + (options.retentionMs ?? CHAT_TEMPORARY_RETENTION_MS)
    )
    return kept === 'git' ? 'git' : 'recent'
  } catch {
    return 'unreadable'
  }
}

export async function* scanChatTemporaryStorage(
  stateDirectory: string,
  options: ChatTemporaryOptions,
  isStopped: () => boolean
): AsyncGenerator<ChatTemporaryEntry> {
  const { now = Date.now(), listHeld, recentUntil } = options
  const scratch = options.scope === 'scratch-generated'
  if (scratch && (!options.discardGeneratedOutputs || !options.isGeneratedOutput)) {
    return
  }
  const budget = temporaryScanBudget(isStopped, options.signal, options.onIncomplete)
  const root = storageRoot(stateDirectory, options)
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
    if (!(await ownsFolder(folder, chat.name, options))) {
      continue
    }
    const sessionAllowed = await options.canRemoveSession?.(chat.name, folder)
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
    if (!scratch && held && !held.has(chat.name)) {
      const outputs = options.isGeneratedOutput
        ? await temporaryGeneratedOutputs(folder, budget, options.isGeneratedOutput)
        : []
      if (
        (await temporaryEntryKeptBy(folder, Infinity, budget, false, {
          retainGit: options.expireGitSandboxes !== true,
          generatedRoots: new Set(outputs.map((output) => output.path))
        })) === null
      ) {
        yield {
          path: folder,
          reason: 'chat-removed',
          sessionKey: chat.name,
          generatedOutputs: outputs
        }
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
    const targets = checkout
      ? [folder]
      : entries
          .filter(
            (entry) => entry.name !== OWNER_MARKER && !entry.name.startsWith('.orca-removing-')
          )
          .map((entry) => join(folder, entry.name))
    if (!scratch && targets.length === 0) {
      seen.add(folder)
      yield {
        path: folder,
        reason: await entryReason(folder, now, recentUntil, budget, options),
        sessionKey: chat.name
      }
      continue
    }
    for (const path of targets) {
      if (isStopped()) {
        return
      }
      seen.add(path)
      let outputs: { path: string; checkoutPath: string }[] = []
      if (
        !bare &&
        options.isGeneratedOutput &&
        (await options.canRemoveSession?.(chat.name, folder)) === true
      ) {
        outputs = await temporaryGeneratedOutputs(path, budget, options.isGeneratedOutput)
      }
      const reason = scratch
        ? 'git'
        : await entryReason(
            path,
            now,
            recentUntil,
            budget,
            options,
            new Set(outputs.map((output) => output.path))
          )
      if (reason === 'idle') {
        yield { path, reason, sessionKey: chat.name, generatedOutputs: outputs }
        continue
      }
      for (const output of options.discardGeneratedOutputs ? outputs : []) {
        if (
          (await temporaryEntryKeptBy(
            output.path,
            now - (options.retentionMs ?? CHAT_TEMPORARY_RETENTION_MS),
            budget,
            false,
            { generatedOutput: true }
          )) === null
        ) {
          yield { ...output, reason: 'generated-output', sessionKey: chat.name }
        }
      }

      yield { path, reason, sessionKey: chat.name, generatedOutputs: outputs }
    }
  }
  for (const path of recentUntil?.keys() ?? []) {
    if (!seen.has(path)) {
      recentUntil?.delete(path)
    }
  }
}
