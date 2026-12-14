import { rotateTemporaryFolders } from './native-chat-temporary-scan-budget'
import { maintainTemporaryRecoveryArchives } from './native-chat-temporary-archive-maintenance'
import {
  reclaimTemporaryCheckouts,
  type TemporaryCheckoutHold
} from './native-chat-temporary-checkout-budget'
import type { TemporaryStorageGit } from './native-chat-temporary-archive-git'
import { lstat, readdir, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { inspectAgentStorage } from './agent-storage-overview'
import type { TemporaryCheckoutCursor } from './native-chat-temporary-checkouts'
import { chatTemporaryRoot, ownedByOrca, CHAT_FOLDER_NAME } from './native-chat-temporary-folder'
import {
  CHAT_TEMPORARY_RETENTION_MS,
  inspectChatTemporaryStorage,
  inspectChatTemporaryParks,
  sweepChatTemporaryStorage,
  type ChatTemporaryOptions
} from './native-chat-temporary-storage'

export const CHAT_TEMPORARY_BUDGET_BYTES = 20 * 1024 ** 3
export const CHAT_TEMPORARY_FREE_RESERVE_BYTES = 40 * 1024 ** 3
const GENERATED_IDLE_MS = 60 * 60_000

type TemporaryBudgetChat = {
  key: string
  measuredBytes: number
  partial: boolean
  pressure: boolean
  candidates: number
  paths: string[]
  checkoutPaths: string[]
  archiveRecords: string[]
  heldCheckouts: TemporaryCheckoutHold[]
}

export type ChatTemporaryBudgetCursor = {
  agedAfter?: string
  after?: string
  checkouts: Map<string, TemporaryCheckoutCursor>
  clones?: Map<string, TemporaryCheckoutCursor>
  archiveHeld?: Set<string>
}

export type ChatTemporaryBudgetOptions = ChatTemporaryOptions & {
  onArchiveCompacted?: (source: string, record: string) => void
  publishedRepositories?: readonly string[]
  archiveNow?: number
  archiveBudgetBytes?: number
  archiveRetentionMs?: number
  archivesOnly?: boolean
  skipGeneratedReclaim?: boolean
  reclaimCheckouts?: boolean
  runGit?: TemporaryStorageGit
  dependencyRoots?: readonly string[]
  canRemoveCheckout?: (key: string, original: string, current: string) => Promise<boolean | null>
  onCheckoutArchiveStarted?: (path: string) => void
  onCheckoutReclaimed?: (path: string, record: string) => void
  onCheckoutHeld?: (path: string, error: unknown) => void
  maxChatBytes?: number
  minimumFreeBytes?: number
  generatedIdleMs?: number
  apply?: boolean
  isStopped?: () => boolean
  maxRunMs?: number
  cursor?: ChatTemporaryBudgetCursor
}

function inactiveChatOptions(
  options: ChatTemporaryBudgetOptions,
  key: string,
  idleMs: number,
  retained: boolean | undefined
): ChatTemporaryBudgetOptions | null {
  if (retained === undefined || !options.canRemoveSession || !options.reclaimCheckouts) {
    return null
  }
  const idle = async (path: string) =>
    (await options.canRemoveSession?.(key, path)) === true &&
    options.listHeld?.()?.has(key) === retained
  return {
    ...options,
    generatedIdleMs: retained
      ? Math.max(idleMs, options.retentionMs ?? CHAT_TEMPORARY_RETENTION_MS)
      : idleMs,
    canRemoveCheckout: async (session, original, current) =>
      (await idle(current)) &&
      (await options.canRemoveCheckout?.(session, original, current)) === true,
    canRemoveGeneratedOutput: async (session, checkout, output) =>
      (await idle(output)) &&
      (await options.canRemoveGeneratedOutput?.(session, checkout, output)) === true
  }
}

export async function reclaimChatTemporaryBudget(
  stateDirectory: string,
  options: ChatTemporaryBudgetOptions = {}
): Promise<{
  removed: number
  checkoutsRemoved: number
  failed: number
  chats: TemporaryBudgetChat[]
  freeBytesBefore: number
  freeBytesAfter: number
  archiveMaintenance: { migrated: number; expired: number; pending: boolean; bytes: number }
}> {
  const maxBytes = options.maxChatBytes ?? CHAT_TEMPORARY_BUDGET_BYTES
  const reserve = options.minimumFreeBytes ?? CHAT_TEMPORARY_FREE_RESERVE_BYTES
  const idleMs = options.generatedIdleMs ?? GENERATED_IDLE_MS
  const maxRunMs = options.maxRunMs ?? 60_000
  let started = performance.now()
  const externallyStopped = (): boolean =>
    options.signal?.aborted === true || options.isStopped?.() === true
  const isStopped = (): boolean => externallyStopped() || performance.now() - started >= maxRunMs
  if (
    !Number.isFinite(maxRunMs) ||
    maxRunMs < 0 ||
    maxRunMs > 600_000 ||
    !Number.isFinite(maxBytes) ||
    maxBytes <= 0 ||
    !Number.isFinite(reserve) ||
    reserve < 0 ||
    !Number.isFinite(idleMs) ||
    idleMs < 0
  ) {
    throw new Error('Temporary storage budgets must be finite non-negative values')
  }
  const freeBytes = async (): Promise<number> => {
    const disk = await statfs(stateDirectory)
    return disk.bavail * disk.bsize
  }
  const before = await freeBytes()
  const chats: TemporaryBudgetChat[] = []
  const result = {
    removed: 0,
    checkoutsRemoved: 0,
    failed: 0,
    chats,
    archiveMaintenance: { migrated: 0, expired: 0, pending: false, bytes: 0 },
    freeBytesBefore: before,
    freeBytesAfter: before
  }
  if (options.apply && options.reclaimCheckouts) {
    result.archiveMaintenance = await maintainTemporaryRecoveryArchives(
      stateDirectory,
      options,
      isStopped
    )
    started = performance.now()
  }
  if (options.archivesOnly) {
    result.freeBytesAfter = await freeBytes()
    return result
  }
  const root = chatTemporaryRoot(stateDirectory)
  if (!(await lstat(root).catch(() => null))?.isDirectory()) {
    return result
  }
  if (options.apply) {
    const retained = await inspectChatTemporaryParks(stateDirectory, options, true)
    if (retained.length) {
      options.onIncomplete?.()
    }
  }
  const folders = await readdir(root, { withFileTypes: true })
  rotateTemporaryFolders(folders, options.cursor?.after)
  const held = options.reclaimCheckouts ? options.listHeld?.() : null
  for (const entry of folders) {
    options.signal?.throwIfAborted()
    if (isStopped()) {
      options.onIncomplete?.()
      break
    }
    if (
      !entry.isDirectory() ||
      !CHAT_FOLDER_NAME.test(entry.name) ||
      (options.sessionKeys && !options.sessionKeys.has(entry.name))
    ) {
      continue
    }
    const path = join(root, entry.name)
    if (!(await ownedByOrca(path, entry.name))) {
      continue
    }
    const usage = await inspectAgentStorage(path, options.signal, {
      maxEntries: 250_000,
      maxMs: 10_000
    })
    if (options.cursor) {
      options.cursor.after = entry.name
    }
    if (usage.partial) {
      options.onIncomplete?.()
    }
    const pressure =
      usage.partial || usage.totals.uniqueAllocatedBytes > maxBytes || (await freeBytes()) < reserve
    const chat: TemporaryBudgetChat = {
      key: entry.name,
      measuredBytes: usage.totals.uniqueAllocatedBytes,
      partial: usage.partial,
      pressure,
      candidates: 0,
      paths: [],
      checkoutPaths: [],
      archiveRecords: [],
      heldCheckouts: []
    }
    result.chats.push(chat)
    if (!pressure && usage.entries.length <= 1) {
      continue
    }
    const policy = pressure
      ? options
      : inactiveChatOptions(options, entry.name, idleMs, held?.has(entry.name))
    if (!policy) {
      continue
    }
    const scoped: ChatTemporaryOptions = {
      ...policy,
      listHeld: undefined,
      scope: 'temporary',
      sessionKeys: new Set([entry.name]),
      generatedOnly: true,
      stopSelecting: () =>
        isStopped() || (options.reclaimCheckouts === true && performance.now() - started >= 20_000),
      checkoutCursor: options.cursor?.checkouts,
      discardGeneratedOutputs: true,
      expireGitSandboxes: false,
      retentionMs: policy.generatedIdleMs ?? idleMs,
      onReclaimed: (path) => {
        chat.paths.push(path)
        options.onReclaimed?.(path)
      }
    }
    if (!options.skipGeneratedReclaim && options.apply) {
      const swept = await sweepChatTemporaryStorage(stateDirectory, scoped, externallyStopped)
      result.removed += swept.removed
      result.failed += swept.failed
      chat.candidates = swept.removed
    } else if (!options.skipGeneratedReclaim) {
      chat.paths = (await inspectChatTemporaryStorage(stateDirectory, scoped, externallyStopped))
        .filter((row) => row.reason === 'generated-output')
        .map((row) => row.path)
      chat.candidates = chat.paths.length
    }
    if (options.reclaimCheckouts && !isStopped()) {
      if (options.cursor && !options.cursor.clones) {
        options.cursor.clones = new Map()
      }
      const checkouts = await reclaimTemporaryCheckouts(stateDirectory, entry.name, {
        ...policy,
        stopSelecting: isStopped
      })
      chat.checkoutPaths = checkouts.paths
      chat.archiveRecords = checkouts.records
      chat.heldCheckouts = checkouts.held
      result.checkoutsRemoved += options.apply ? checkouts.paths.length : 0
      result.failed += checkouts.failed
    }
  }
  result.freeBytesAfter = await freeBytes()
  return result
}
