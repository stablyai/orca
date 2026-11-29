import { lstat, readlink, realpath } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import {
  isPathInsideOrEqual,
  isWindowsAbsolutePathLike,
  relativePathInsideRoot
} from '../../shared/file-access/cross-platform-path'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import { botHomeFolder, botsRootFolder, isBotsProjectGroup, sameBotHostPath } from './bot-home'
import { resolvePhysicalPathUnderRoot } from './bot-home-physical-containment'

const MAX_DANGLING_SYMLINK_HOPS = 40

function sameLocalPathFlavor(left: string, right: string): boolean {
  return isWindowsAbsolutePathLike(left) === isWindowsAbsolutePathLike(right)
}

async function lstatOrNull(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    const code = errnoCodeOrUnknown(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return null
    }
    if (code === 'ELOOP') {
      throw new Error('bot_home_symlink_escape')
    }
    throw error
  }
}

async function realpathOrMissing(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch (error) {
    const code = errnoCodeOrUnknown(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return null
    }
    if (code === 'ELOOP') {
      throw new Error('bot_home_symlink_escape')
    }
    throw error
  }
}

/** Resolves `targetPath` through symlinks (including dangling/ancestor symlinks) while keeping missing tail segments. */
export async function resolvePhysicalDestination(
  targetPath: string,
  remainingHops = MAX_DANGLING_SYMLINK_HOPS
): Promise<string> {
  const pathOps = isWindowsAbsolutePathLike(targetPath) ? win32 : posix
  const resolved = await realpathOrMissing(targetPath)
  if (resolved !== null) {
    return resolved
  }
  const missing: string[] = []
  let current = targetPath
  for (;;) {
    const entry = await lstatOrNull(current)
    if (entry?.isSymbolicLink()) {
      if (remainingHops <= 0) {
        throw new Error('bot_home_symlink_escape')
      }
      const linkTarget = await readlink(current).catch((error: unknown) => {
        if (errnoCodeOrUnknown(error) === 'ENOENT') {
          return null
        }
        throw error
      })
      if (linkTarget !== null) {
        const nextBase = pathOps.resolve(pathOps.dirname(current), linkTarget)
        const nextTarget = missing.length > 0 ? pathOps.join(nextBase, ...missing) : nextBase
        return resolvePhysicalDestination(nextTarget, remainingHops - 1)
      }
    }
    missing.unshift(pathOps.basename(current))
    const parent = pathOps.dirname(current)
    if (parent === current) {
      return targetPath
    }
    current = parent
    const parentResolved = await realpathOrMissing(current)
    if (parentResolved !== null) {
      return pathOps.join(parentResolved, ...missing)
    }
  }
}

/** Rejects an external workspace root or explicit cwd that enters `botsRoot` or another bot's Home (lexically or via symlink). */
export async function assertExternalPathNotInForeignBotHome(
  candidatePath: string,
  context: {
    botsRoot: string
    realBotsRoot: string
    ownHomePath: string
    realOwnHome: string
    otherBotHomePaths: readonly string[]
  }
): Promise<void> {
  if (!sameLocalPathFlavor(candidatePath, context.botsRoot)) {
    return
  }
  const insideLexicalBotsRoot = await resolvePhysicalPathUnderRoot(
    context.botsRoot,
    candidatePath
  ).then(
    () => true,
    (error: unknown) => {
      if (error instanceof Error && error.message === 'bot_home_outside_root') {
        return false
      }
      throw error
    }
  )
  if (insideLexicalBotsRoot) {
    const insideOwnHome = await resolvePhysicalPathUnderRoot(
      context.ownHomePath,
      candidatePath
    ).then(
      () => true,
      (error: unknown) => {
        if (error instanceof Error && error.message === 'bot_home_outside_root') {
          return false
        }
        throw error
      }
    )
    if (!insideOwnHome) {
      throw new Error('bot_home_not_owned')
    }
    return
  }
  const resolvedDest = await resolvePhysicalDestination(candidatePath)
  if (
    relativePathInsideRoot(context.realBotsRoot, resolvedDest) !== null &&
    relativePathInsideRoot(context.realOwnHome, resolvedDest) === null
  ) {
    throw new Error('bot_home_not_owned')
  }
  for (const otherHome of context.otherBotHomePaths) {
    if (relativePathInsideRoot(otherHome, resolvedDest) !== null) {
      throw new Error('bot_home_not_owned')
    }
    const resolvedOther = await resolvePhysicalDestination(otherHome).catch(() => null)
    if (resolvedOther && relativePathInsideRoot(resolvedOther, resolvedDest) !== null) {
      throw new Error('bot_home_not_owned')
    }
  }
}

/** Refuses creating or pointing a local folder workspace at `botsRoot` or any Bot/Group Home. */
export async function assertFolderWorkspacePathNotBotHome(input: {
  folderPath: string
  projectGroup: Pick<ProjectGroup, 'id' | 'parentPath' | 'connectionId'>
  connectionId: string | null
  bots: readonly Pick<Bot, 'id' | 'folder' | 'folderWorkspaceId'>[]
  committedBotIds?: ReadonlySet<string>
  folderWorkspaces: readonly Pick<
    FolderWorkspace,
    'id' | 'projectGroupId' | 'folderPath' | 'connectionId'
  >[]
  projectGroups: readonly Pick<ProjectGroup, 'id' | 'parentPath' | 'connectionId'>[]
  excludeFolderWorkspaceId?: string
  botsRoot?: string
}): Promise<void> {
  if (input.connectionId) {
    return
  }
  const botsRoot = input.botsRoot ?? botsRootFolder()
  if (!sameLocalPathFlavor(input.folderPath, botsRoot)) {
    return
  }
  const realBotsRoot = await resolvePhysicalDestination(botsRoot)
  const resolvedTarget = await resolvePhysicalDestination(input.folderPath)
  const isBotsGroup = isBotsProjectGroup(input.projectGroup, botsRoot)
  if (!isBotsGroup) {
    if (
      isPathInsideOrEqual(botsRoot, input.folderPath) ||
      isPathInsideOrEqual(realBotsRoot, resolvedTarget)
    ) {
      throw new Error('folder_workspace_bot_home_conflict')
    }
  } else if (
    sameBotHostPath(botsRoot, input.folderPath, botsRoot) ||
    sameBotHostPath(realBotsRoot, resolvedTarget, realBotsRoot)
  ) {
    throw new Error('folder_workspace_bot_home_conflict')
  }
  for (const bot of input.bots) {
    // `allocateBotHome` checkpoints a pending bot with `folderWorkspaceId === bot.id` before calling `createFolderWorkspace`.
    if (
      isBotsGroup &&
      input.committedBotIds &&
      !input.committedBotIds.has(bot.id) &&
      bot.folderWorkspaceId === bot.id
    ) {
      continue
    }
    const home = botHomeFolder(bot, botsRoot)
    const realHome = await resolvePhysicalDestination(home)
    if (
      isPathInsideOrEqual(home, input.folderPath) ||
      isPathInsideOrEqual(realHome, resolvedTarget)
    ) {
      throw new Error('folder_workspace_bot_home_conflict')
    }
  }
  if (!isBotsGroup) {
    return
  }
  const botsGroupIds = new Set(
    input.projectGroups
      .filter((group) => isBotsProjectGroup(group, botsRoot))
      .map((group) => group.id)
  )
  for (const existing of input.folderWorkspaces) {
    if (
      existing.id === input.excludeFolderWorkspaceId ||
      existing.connectionId ||
      (!botsGroupIds.has(existing.projectGroupId) &&
        !isPathInsideOrEqual(botsRoot, existing.folderPath))
    ) {
      continue
    }
    const realExisting = await resolvePhysicalDestination(existing.folderPath)
    if (
      isPathInsideOrEqual(existing.folderPath, input.folderPath) ||
      isPathInsideOrEqual(input.folderPath, existing.folderPath) ||
      isPathInsideOrEqual(realExisting, resolvedTarget) ||
      isPathInsideOrEqual(resolvedTarget, realExisting)
    ) {
      throw new Error('folder_workspace_bot_home_conflict')
    }
  }
}

export type FolderWorkspacePathGuardStore = {
  getBots?: () => readonly Pick<Bot, 'id' | 'folder' | 'folderWorkspaceId'>[]
  getBotsIncludingPending?: () => readonly Pick<Bot, 'id' | 'folder' | 'folderWorkspaceId'>[]
  getFolderWorkspaces?: () => readonly Pick<
    FolderWorkspace,
    'id' | 'projectGroupId' | 'folderPath' | 'connectionId'
  >[]
  getProjectGroups?: () => readonly Pick<ProjectGroup, 'id' | 'parentPath' | 'connectionId'>[]
}

/** Convenience wrapper reading current bots, groups, and folder workspaces from `store`. */
export function assertStoreFolderWorkspacePathNotBotHome(
  store: FolderWorkspacePathGuardStore,
  input: {
    folderPath: string
    projectGroupId: string
    connectionId: string | null
    excludeFolderWorkspaceId?: string
    botsRoot?: string
  }
): Promise<void> {
  const projectGroups = store.getProjectGroups?.() ?? []
  const committedBots = store.getBots?.() ?? []
  const projectGroup = projectGroups.find((entry) => entry.id === input.projectGroupId) ?? {
    id: input.projectGroupId,
    parentPath: null,
    connectionId: input.connectionId
  }
  return assertFolderWorkspacePathNotBotHome({
    folderPath: input.folderPath,
    projectGroup,
    connectionId: input.connectionId,
    bots: store.getBotsIncludingPending?.() ?? committedBots,
    committedBotIds: new Set(committedBots.map((entry) => entry.id)),
    folderWorkspaces: store.getFolderWorkspaces?.() ?? [],
    projectGroups,
    excludeFolderWorkspaceId: input.excludeFolderWorkspaceId,
    botsRoot: input.botsRoot
  })
}
