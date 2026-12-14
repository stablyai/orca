import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { ChatTemporaryGitExpiry } from './native-chat-temporary-expiry'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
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
import { nativeChatScratchFolderName } from './native-chat-scratch-folder'

export type ChatTemporarySweepDeps = {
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
}

export type ChatTemporarySweepHooks = Pick<
  ChatTemporarySweepDeps,
  'temporaryDependencyRoots' | 'protectedTemporaryPaths' | 'temporaryGitExpiry'
> & { canRemoveTemporarySession?: ChatTemporarySweepDeps['canRemoveSession'] }

export async function sweepChatTemporaryFolders(
  deps: ChatTemporarySweepDeps,
  recentUntil?: Map<string, number>,
  isStopped: () => boolean = () => false,
  budgetCursor?: ChatTemporaryBudgetCursor,
  signal?: AbortSignal
): Promise<{ removed: number; failed: number }> {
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
