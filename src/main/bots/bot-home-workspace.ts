import { dirname, join, relative, resolve } from 'node:path'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../shared/file-access/cross-platform-path'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { BotControllerDependencies } from './bot-controller'
import { botsRootFolder, localBotHomeFilesystem } from './bot-home'

/** Resolves `<bots root>/group-<slug>` only when it is a direct child under `botsRoot`. */
export function resolveBotGroupHomeFolder(botsRoot: string, folder: string): string | null {
  if (!folder.startsWith('group-') || /[/\\\0]/.test(folder) || folder === '..') {
    return null
  }
  const root = resolve(botsRoot)
  const target = resolve(root, folder)
  return relative(root, target) === folder &&
    normalizeRuntimePathForComparison(dirname(target)) === normalizeRuntimePathForComparison(root)
    ? target
    : null
}

/** Removes `<bots root>/group-<slug>` on disk after containment, non-bot, and surviving-reference checks. */
export async function removeBotGroupHomeFolder(
  deps: Pick<BotControllerDependencies, 'botsRoot' | 'filesystem' | 'getStore'>,
  folder: string,
  excludeWorkspaceId?: string
): Promise<boolean> {
  const target = resolveBotGroupHomeFolder(deps.botsRoot(), folder)
  const store = target ? (deps.getStore?.() ?? null) : null
  if (
    !target ||
    !store?.getFolderWorkspaces ||
    !store.getRepos ||
    (await deps.filesystem.readText(join(target, 'bot.json'))) !== null
  ) {
    return false
  }
  const isUsed = (p?: string) => (p ? isPathInsideOrEqual(target, p) : false)
  const referenced =
    store
      .getFolderWorkspaces()
      .some((f) => f.id !== excludeWorkspaceId && !f.connectionId && isUsed(f.folderPath)) ||
    store.getRepos().some((r) => !r.connectionId && isUsed(r.path))
  if (referenced) {
    return false
  }
  await deps.filesystem.removeTree(target).catch((error: unknown) => {
    if (errnoCodeOrUnknown(error) !== 'ENOENT') {
      throw error
    }
  })
  return true
}

/** Removes a group's folder workspace and its `<bots root>/group-<slug>` directory without taking the bot queue. */
export async function removeBotGroupHome(
  runtime: {
    deleteFolderWorkspace: (id: string, options?: { allowBotHome?: boolean }) => Promise<unknown>
    requireStore?: () => RuntimeStore
    getStore?: () => RuntimeStore | null
    botHomeDeps?: Pick<BotControllerDependencies, 'botsRoot' | 'filesystem'> & {
      getStore?: () => RuntimeStore | null
    }
  },
  home: { folderWorkspaceId: string; folder?: string }
): Promise<void> {
  await runtime.deleteFolderWorkspace(home.folderWorkspaceId, { allowBotHome: true })
  if (!home.folder) {
    return
  }
  const d = runtime.botHomeDeps
  const getStore =
    d?.getStore ??
    (() => {
      try {
        return runtime.getStore ? runtime.getStore() : (runtime.requireStore?.() ?? null)
      } catch {
        return null
      }
    })
  const deps = {
    botsRoot: d?.botsRoot ?? botsRootFolder,
    filesystem: d?.filesystem ?? localBotHomeFilesystem,
    getStore
  }
  await removeBotGroupHomeFolder(deps, home.folder, home.folderWorkspaceId).catch((err: unknown) =>
    console.warn('[bot-groups] could not remove group home folder', err)
  )
}

/** Syncs a group's home folder display name without changing its path; failures stay non-fatal. */
export async function syncBotGroupHomeFolderName(
  runtime: {
    updateFolderWorkspace?: (id: string, updates: { name: string }) => Promise<unknown>
  },
  folderWorkspaceId: string,
  name: string
): Promise<void> {
  if (typeof runtime.updateFolderWorkspace !== 'function') {
    return
  }
  await runtime
    .updateFolderWorkspace(folderWorkspaceId, { name })
    .catch((error: unknown) =>
      console.warn('[bot-groups] could not sync group home folder name', error)
    )
}
