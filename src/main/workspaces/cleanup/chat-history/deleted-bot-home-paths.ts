import { basename, dirname, isAbsolute } from 'node:path'
import { hasAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForLocalPlatform } from '../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { botHomeFolder, botsRootFolder } from '../../../bots/bot-home'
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

/** Two spellings of the same local folder, compared like `isDirectChildOfFolder`. */
export function localFolderPathsEqual(a: string, b: string): boolean {
  return comparableFolderPath(a) === comparableFolderPath(b)
}

export const lookupFolderWorkspace = (
  store: Pick<RuntimeStore, 'getFolderWorkspace' | 'getFolderWorkspaces'>,
  id: string
) =>
  typeof store.getFolderWorkspace === 'function'
    ? store.getFolderWorkspace(id)
    : store.getFolderWorkspaces?.().find((entry) => entry.id === id)

/** True when `candidate` is a direct child of any accepted spelling of this host's bots root. */
export function isLocalBotHomeDirectory(
  candidate: string | undefined,
  botsRoots?: string | readonly string[] | null
): boolean {
  if (!candidate) {
    return false
  }
  const roots =
    typeof botsRoots === 'string'
      ? [botsRoots]
      : botsRoots != null
        ? botsRoots
        : [resolveChatHistoryBotsRoot(botsRoots)].filter((r): r is string => r !== null)
  return roots.some((root) => isDirectChildOfFolder(candidate, root))
}

/** Home folders of every local live or pending bot so they remain protected even before workspace registration. */
export function listedBotHomePaths(store: RuntimeStore, botsRoot?: string | null): string[] {
  const root = resolveChatHistoryBotsRoot(botsRoot)
  if (!root || parseWslUncPath(root)) {
    return []
  }
  return (store.getBotsIncludingPending?.() ?? store.getBots?.() ?? [])
    .filter((bot) => bot.hostId === LOCAL_EXECUTION_HOST_ID && Boolean(bot.folder))
    .map((bot) => botHomeFolder(bot, root))
}
