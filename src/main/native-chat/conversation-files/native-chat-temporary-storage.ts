// A chat's disposable build and test data: removed with the chat, or entry by entry once idle.
// Node builtins only: the reclaim script loads this file without a bundler.
import { rm } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { temporaryScanBudget, parkTemporaryEntry } from './native-chat-temporary-entry-state.ts'
import {
  finishTemporaryPark,
  inspectTemporaryParks,
  type TemporaryRetainedPark
} from './native-chat-temporary-park-records.ts'
import {
  scanChatTemporaryStorage,
  storageRoot,
  ownsFolder,
  CHAT_TEMPORARY_RETENTION_MS,
  type ChatTemporaryEntry,
  type ChatTemporaryOptions
} from './native-chat-temporary-candidates.ts'
export { chatTemporaryRoot, prepareChatTemporaryFolder } from './native-chat-temporary-folder.ts'
export { CHAT_TEMPORARY_RETENTION_MS } from './native-chat-temporary-candidates.ts'
export type {
  ChatTemporaryEntry,
  ChatTemporaryOptions
} from './native-chat-temporary-candidates.ts'
const MAX_REMOVALS_PER_RUN = 200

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

/** Owned temporary entries expire; scratch selects only explicitly approved generated outputs. */
export async function sweepChatTemporaryStorage(
  stateDirectory: string,
  options: ChatTemporaryOptions = {},
  isStopped: () => boolean = () => false
): Promise<{ removed: number; failed: number }> {
  const result = { removed: 0, failed: 0 }
  const now = options.now ?? Date.now()
  const scan = scanChatTemporaryStorage(stateDirectory, { ...options, now }, isStopped)
  try {
    for await (const entry of scan) {
      if (options.stopSelecting?.()) {
        options.onIncomplete?.()
        break
      }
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
        const budget = temporaryScanBudget(isStopped, options.signal, options.onIncomplete)
        const allowed = async (parkedPath?: string): Promise<boolean> => {
          if (isStopped() || options.signal?.aborted) {
            return false
          }
          const session = entry.sessionKey
          if (
            !session ||
            !(await ownsFolder(
              parkedPath && entry.path === join(storageRoot(stateDirectory, options), session)
                ? parkedPath
                : join(storageRoot(stateDirectory, options), session),
              session,
              options
            ))
          ) {
            return false
          }
          const removable = options.generatedOnly
            ? entry.reason === 'generated-output' &&
              entry.checkoutPath &&
              (await options.canRemoveGeneratedOutput?.(
                session,
                entry.checkoutPath,
                parkedPath ?? entry.path
              )) === true
            : (await options.canRemoveSession?.(session, parkedPath ?? entry.path)) === true
          if (!removable) {
            return false
          }
          for (const output of entry.generatedOutputs ?? []) {
            const relocate = (path: string): string =>
              parkedPath ? join(parkedPath, relative(entry.path, path)) : path
            if (
              !(await options.isGeneratedOutput?.(
                relocate(output.checkoutPath),
                relocate(output.path)
              ))
            ) {
              return false
            }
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
          storageRoot(stateDirectory, options),
          entry.path,
          entry.reason === 'chat-removed'
            ? now
            : now - (options.retentionMs ?? CHAT_TEMPORARY_RETENTION_MS),
          budget,
          allowed,
          {
            retainGit: entry.reason === 'generated-output' || options.expireGitSandboxes !== true,
            generatedOutput: entry.reason === 'generated-output',
            generatedRoots: new Set(entry.generatedOutputs?.map((output) => output.path))
          }
        )
        if (target !== null) {
          await rm(target, { recursive: true, force: true })
          await finishTemporaryPark(target)
          result.removed += 1
          options.onReclaimed?.(entry.path)
        }
      } catch (error) {
        result.failed += 1
        options.onFailure?.(entry.path, error)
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
    storageRoot(stateDirectory, options),
    temporaryScanBudget(() => false, options.signal, options.onIncomplete),
    (key, candidateFolder) =>
      ownsFolder(candidateFolder ?? join(storageRoot(stateDirectory, options), key), key, options),
    restore,
    options.sessionKeys
  )
}
