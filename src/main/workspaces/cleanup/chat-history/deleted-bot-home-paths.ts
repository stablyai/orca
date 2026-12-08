import { basename, dirname, isAbsolute } from 'node:path'
import { hasAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForLocalPlatform } from '../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import { botHomeFolder, botsRootFolder } from '../../../bots/bot-home'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'

function comparableFolderPath(value: string): string {
  const normalized = normalizeRuntimePathForLocalPlatform(value, process.platform)
  return process.platform === 'linux'
    ? normalized
    : normalized.normalize('NFC').toUpperCase().toLowerCase()
}

export const resolveChatHistoryBotsRoot = (botsRoot?: string | null): string | null =>
  botsRoot !== undefined ? botsRoot : hasAppEnvironment() ? botsRootFolder() : null

/** True only when `candidate` is an absolute local path sitting directly inside `parent`. */
export function isDirectChildOfFolder(candidate: string, parent: string): boolean {
  if (
    !isAbsolute(candidate) ||
    !isAbsolute(parent) ||
    parseWslUncPath(candidate) ||
    parseWslUncPath(parent) ||
    candidate.split(/[\\/]/u).some((segment) => segment === '.' || segment === '..')
  ) {
    return false
  }
  const normalized = normalizeRuntimePathForLocalPlatform(candidate, process.platform)
  const candidateParent = dirname(normalized)
  const child = basename(normalized)
  return (
    candidateParent !== normalized &&
    Boolean(child) &&
    child !== '.' &&
    child !== '..' &&
    comparableFolderPath(candidateParent) === comparableFolderPath(parent)
  )
}

/** True when `candidate` is a direct child of any accepted spelling of this host's bots root. */
export function isLocalBotHomeDirectory(
  candidate: string | undefined,
  botsRoots?: string | readonly string[] | null
): boolean {
  if (!candidate) {
    return false
  }
  if (typeof botsRoots !== 'string' && botsRoots != null) {
    return botsRoots.some((root) => isDirectChildOfFolder(candidate, root))
  }
  const root = typeof botsRoots === 'string' ? botsRoots : resolveChatHistoryBotsRoot(botsRoots)
  return root !== null && isDirectChildOfFolder(candidate, root)
}

/** What Orca still lists: checkouts, folder projects, live/pending bots, workspaces, and renamed paths. */
export function listedWorkspacePaths(store: RuntimeStore, botsRoot?: string | null): string[] {
  const root = resolveChatHistoryBotsRoot(botsRoot)
  const botHomes =
    root && !parseWslUncPath(root)
      ? (store.getBotsIncludingPending?.() ?? store.getBots?.() ?? [])
          .filter((bot) => bot.hostId === LOCAL_EXECUTION_HOST_ID && Boolean(bot.folder))
          .map((bot) => botHomeFolder(bot, root))
      : []
  const metas = [
    ...Object.entries(store.getAllWorktreeMeta()),
    ...Object.entries(readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID))
  ]
  const worktreePaths = metas.flatMap(([id, meta]) =>
    [id, ...(meta.priorWorktreeIds ?? [])].flatMap((entry) => {
      const path = splitWorktreeId(entry)?.worktreePath
      return path ? [path] : []
    })
  )
  return [
    ...store.getRepos().map((repo) => repo.path),
    ...(store.getFolderWorkspaces?.() ?? []).map((folder) => folder.folderPath),
    ...botHomes,
    ...worktreePaths
  ].filter((path) => !parseWslUncPath(path))
}
