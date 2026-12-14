// Keep scratch folders for every retained chat, regardless of age; remove only folders without records.
// Restore legacy .expired folders still belonging to chats; cleanup failures never block startup.

import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import type { Dirent } from 'node:fs'
import type { ChatTemporaryGitExpiry } from './native-chat-temporary-expiry'

import { sweepChatTemporaryStorage } from './native-chat-temporary-storage'
import {
  runTemporaryStorageGit,
  proveTemporaryGeneratedOutput
} from './native-chat-temporary-git-output-proof'
import {
  reclaimChatTemporaryBudget,
  type ChatTemporaryBudgetCursor
} from './native-chat-temporary-budget'
import { createTemporaryGeneratedOutputGate } from './native-chat-temporary-process-paths'
import { lstat, readdir, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import {
  isNativeChatScratchFolderName,
  nativeChatScratchFolderName,
  nativeChatScratchRootFor
} from './native-chat-scratch-folder'

export type NativeChatVisualsSweepDeps = {
  temporaryDependencyRoots?: () => readonly string[]
  protectedTemporaryPaths?: () => readonly string[]
  stateDirectory: string
  /** Include unreadable chats; null means the roster cannot be trusted. */
  listHeldSessionIds: () => readonly string[] | null
  canRemoveSession?: (
    sessionKey: string,
    currentPath?: string
  ) => boolean | null | Promise<boolean | null>
  temporaryGitExpiry?: () => ChatTemporaryGitExpiry
  logger: StructuredAgentSessionLogger
  remove?: (path: string) => Promise<void>
}

export type NativeChatVisualsSweepResult = { removed: number; failed: number }

// Legacy cleanup renamed folders before removal; interrupted removals leave these behind.
const EXPIRED_SUFFIX = '.expired'
const MAX_REMOVALS_PER_RUN = 200
const YIELD_EVERY = 32

async function listFolders(root: string): Promise<Dirent[]> {
  try {
    if (!(await lstat(root)).isDirectory()) {
      return []
    }
    return await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return []
    }
    throw error
  }
}

export async function sweepNativeChatVisualsFolders(
  deps: NativeChatVisualsSweepDeps,
  isStopped: () => boolean = () => false
): Promise<NativeChatVisualsSweepResult> {
  const result = { removed: 0, failed: 0 }
  const root = nativeChatScratchRootFor(deps.stateDirectory)
  // List folders first: each was created after its chat record, so the later roster must include it.
  const entries = await listFolders(root)
  const held = deps.listHeldSessionIds()
  if (!held || entries.length === 0) {
    return result
  }
  const heldFolders = new Set(held.map(nativeChatScratchFolderName))
  const remove = deps.remove ?? ((path: string) => rm(path, { recursive: true, force: true }))
  let visited = 0
  for (const entry of entries) {
    if (isStopped() || result.removed + result.failed >= MAX_REMOVALS_PER_RUN) {
      break
    }
    if (++visited % YIELD_EVERY === 0) {
      await yieldToEventLoop()
    }
    const expired = entry.name.endsWith(EXPIRED_SUFFIX)
    const folderName = expired ? entry.name.slice(0, -EXPIRED_SUFFIX.length) : entry.name
    // Dirents inspect the entry itself; never follow or remove symlinks.
    if (!entry.isDirectory() || !isNativeChatScratchFolderName(folderName)) {
      continue
    }
    try {
      if (heldFolders.has(folderName)) {
        continue
      }
      await remove(join(root, entry.name))
      result.removed += 1
    } catch (error) {
      result.failed += 1
      deps.logger.warn('native-chat scratch folder could not be removed', {
        scope: 'nativeChatVisuals.sweep',
        reason: expired ? 'set-aside' : 'no-record',
        error
      })
    }
  }
  return result
}

/** Temporary data follows the same roster of retained chats as the reports beside it. */
export async function sweepNativeChatTemporaryFolders(
  deps: NativeChatVisualsSweepDeps,
  recentUntil?: Map<string, number>,
  isStopped: () => boolean = () => false,
  budgetCursor?: ChatTemporaryBudgetCursor,
  signal?: AbortSignal
): Promise<NativeChatVisualsSweepResult> {
  const expiry = deps.temporaryGitExpiry?.() ?? { expireGitSandboxes: false }
  const listHeld = () => {
    const held = deps.listHeldSessionIds()
    return held && new Set(held.map(nativeChatScratchFolderName))
  }
  const aged = await sweepChatTemporaryStorage(
    deps.stateDirectory,
    {
      ageCursor: budgetCursor,
      listHeld,
      recentUntil,
      ...expiry,
      expireGitSandboxes: false,
      isGeneratedOutput: proveTemporaryGeneratedOutput,
      canRemoveSession: async (key, currentPath) =>
        (await deps.canRemoveSession?.(key, currentPath)) ?? null
    },
    isStopped
  )
  if (isStopped()) {
    return aged
  }
  const generatedGate = createTemporaryGeneratedOutputGate()
  const checkoutGate = createTemporaryGeneratedOutputGate({ cacheMs: 0 })
  const reclaimed = await reclaimChatTemporaryBudget(deps.stateDirectory, {
    apply: true,
    reclaimCheckouts: true,
    listHeld,
    retentionMs: expiry.retentionMs,
    canRemoveSession: (key, path) => deps.canRemoveSession?.(key, path) ?? null,
    publishedRepositories: deps.protectedTemporaryPaths?.(),
    signal,
    runGit: runTemporaryStorageGit,
    dependencyRoots: deps.temporaryDependencyRoots
      ? [
          join(deps.stateDirectory, 'chat-temporary'),
          join(deps.stateDirectory, 'chat-scratch'),
          ...deps.temporaryDependencyRoots()
        ]
      : undefined,
    canRemoveCheckout: async (key, original, current) => {
      if (isStopped() || !deps.protectedTemporaryPaths) {
        return false
      }
      if (
        (
          await Promise.all(
            deps.protectedTemporaryPaths().map((path) => realpath(path).catch(() => path))
          )
        ).some((path) => isPathInsideOrEqual(original, path) || isPathInsideOrEqual(current, path))
      ) {
        return false
      }
      const allowed = await checkoutGate(key, original, current)
      return allowed === null && process.platform === 'win32'
        ? ((await deps.canRemoveSession?.(key, current)) ?? null)
        : allowed
    },
    isStopped,
    cursor: budgetCursor,
    onFailure: (_path, error) =>
      deps.logger.warn('native-chat generated storage could not be reclaimed', {
        scope: 'nativeChatVisuals.temporarySweep',
        error
      }),
    canRemoveGeneratedOutput: async (key, checkout, path) => {
      if (isStopped()) {
        return false
      }
      const safe = await generatedGate(key, checkout, path)
      return safe === null && process.platform === 'win32'
        ? ((await deps.canRemoveSession?.(key, path)) ?? null)
        : safe
    },
    isGeneratedOutput: proveTemporaryGeneratedOutput
  })
  return {
    removed:
      aged.removed +
      reclaimed.removed +
      reclaimed.checkoutsRemoved +
      reclaimed.archiveMaintenance.migrated +
      reclaimed.archiveMaintenance.expired,
    failed: aged.failed + reclaimed.failed
  }
}

// Delay the first sweep to avoid competing with session restore.
const FIRST_SWEEP_DELAY_MS = 2 * 60_000
const SWEEP_INTERVAL_MS = 30 * 60_000

export function scheduleNativeChatVisualsSweep(deps: NativeChatVisualsSweepDeps): () => void {
  let stopped = false
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | null = null
  const recentUntil = new Map<string, number>()
  const budgetCursor: ChatTemporaryBudgetCursor = { checkouts: new Map() }
  const run = async (): Promise<void> => {
    let delay = SWEEP_INTERVAL_MS
    try {
      await sweepNativeChatVisualsFolders(deps, () => stopped)
      if (!stopped) {
        const temporary = await sweepNativeChatTemporaryFolders(
          deps,
          recentUntil,
          () => stopped,
          budgetCursor,
          controller.signal
        )
        if (temporary.removed > 0) {
          delay = 60_000
        }
        if (temporary.failed) {
          deps.logger.warn('native-chat temporary cleanup was incomplete', {
            scope: 'nativeChatVisuals.temporarySweep',
            ...temporary
          })
        }
      }
    } catch (error) {
      deps.logger.warn('native-chat visuals sweep failed', {
        scope: 'nativeChatVisuals.sweep',
        error
      })
    }
    arm(delay)
  }
  const arm = (delayMs: number): void => {
    if (stopped) {
      return
    }
    timer = setTimeout(() => void run(), delayMs)
    timer.unref?.()
  }
  arm(FIRST_SWEEP_DELAY_MS)
  return () => {
    stopped = true
    controller.abort(new Error('Chat storage cleanup stopped'))
    if (timer) {
      clearTimeout(timer)
    }
  }
}
