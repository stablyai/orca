import { posix, win32 } from 'node:path'
import { MAX_PATH_LENGTH } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { Bot } from '../../shared/bot-types'
import {
  isPathInsideOrEqual,
  isWindowsAbsolutePathLike
} from '../../shared/file-access/cross-platform-path'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botHomeFolder, botsRootFolder, sameBotHostPath } from './bot-home'
import { assertExternalPathNotInForeignBotHome } from './bot-home-destination-guard'
import { resolvePhysicalPathUnderRoot, resolvePhysicalRoot } from './bot-home-physical-containment'

/** Execution location override for a bot session; omitted fields keep the bot's home workspace. */
export type BotSessionTarget = {
  /** Target workspace selector (e.g. `id:worktree:<id>` or `id:folder:<id>`). */
  worktree?: string
  /** Explicit host execution directory (`cwd`); overrides the workspace root while keeping Bot Home identity. */
  workingDirectory?: string
}

/** Validates and normalizes an explicit host execution directory across POSIX and Windows/UNC paths. */
export function normalizeBotWorkingDirectory(workingDirectory: string): string {
  if (
    !workingDirectory.trim() ||
    workingDirectory.includes('\0') ||
    workingDirectory.length > MAX_PATH_LENGTH ||
    /^[/\\]{2}[?.][/\\]/.test(workingDirectory)
  ) {
    throw new Error('bot_working_directory_invalid')
  }
  const nfc = workingDirectory.normalize('NFC')
  if (isWindowsAbsolutePathLike(nfc)) {
    if (
      (nfc.startsWith('\\\\') || nfc.startsWith('//')) &&
      !/^[/\\]{2}[^/\\]+[/\\][^/\\]+/.test(nfc)
    ) {
      throw new Error('bot_working_directory_invalid')
    }
    const normalized = win32.normalize(workingDirectory)
    const result = /^[A-Za-z]:\\$/.test(normalized) ? normalized : normalized.replace(/\\+$/, '')
    if (!result || result.length > MAX_PATH_LENGTH || /^[/\\]{2}[?.][/\\]/.test(result)) {
      throw new Error('bot_working_directory_invalid')
    }
    return result
  }
  if (nfc.startsWith('/') && !nfc.startsWith('//')) {
    const normalized = posix.normalize(workingDirectory)
    const result = normalized === '/' ? '/' : normalized.replace(/\/+$/, '')
    if (result.length > MAX_PATH_LENGTH) {
      throw new Error('bot_working_directory_invalid')
    }
    return result
  }
  throw new Error('bot_working_directory_invalid')
}

/** The selector native chat resolves a bot's home folder workspace by. */
export function botWorkspaceSelector(bot: Pick<Bot, 'folderWorkspaceId'>): string {
  return `id:${folderWorkspaceKey(bot.folderWorkspaceId)}`
}

export function selectorWorkspaceKey(selector: string): string {
  return selector.startsWith('id:') ? selector.slice(3) : selector
}

export type BotTargetValidationOptions = {
  botsRoot?: string
  allBots?: readonly Pick<Bot, 'id' | 'folder' | 'folderWorkspaceId'>[]
  resolvedWorkspaceId?: string
  resolvedWorkspacePath?: string
  deferHomeDirectoryCheck?: boolean
  ignoreProvider?: boolean
}

/** Validates `target`, forbidding cross-bot Home workspaces and Home-workspace + out-of-home `workingDirectory` hybrids. */
export function validateBotSessionTarget(
  bot: Pick<Bot, 'id' | 'folder' | 'folderWorkspaceId'>,
  target: BotSessionTarget | undefined,
  botsRootOrOptions?: string | BotTargetValidationOptions
): { worktree: string; workingDirectory?: string } {
  const opts: BotTargetValidationOptions =
    typeof botsRootOrOptions === 'string'
      ? { botsRoot: botsRootOrOptions }
      : (botsRootOrOptions ?? {})
  const allBots = opts.allBots ?? [bot]
  const worktree = target?.worktree ?? botWorkspaceSelector(bot)
  const workingDirectory =
    target?.workingDirectory !== undefined
      ? normalizeBotWorkingDirectory(target.workingDirectory)
      : undefined
  const candidateKey = opts.resolvedWorkspaceId ?? selectorWorkspaceKey(worktree)
  const homeOwner = allBots.find(
    (entry) => folderWorkspaceKey(entry.folderWorkspaceId) === candidateKey
  )
  if (homeOwner && homeOwner.id !== bot.id) {
    throw new Error('bot_home_not_owned')
  }
  const pathsToCheck = [
    ...(workingDirectory !== undefined ? [workingDirectory] : []),
    ...(!homeOwner && opts.resolvedWorkspacePath !== undefined ? [opts.resolvedWorkspacePath] : [])
  ]
  if (!opts.deferHomeDirectoryCheck && pathsToCheck.length > 0) {
    const botsRoot = opts.botsRoot ?? botsRootFolder()
    const ownHomePath = botHomeFolder(bot, botsRoot)
    const isForeignBotHome = (candidate: string): boolean =>
      (isPathInsideOrEqual(botsRoot, candidate) && !isPathInsideOrEqual(ownHomePath, candidate)) ||
      allBots.some(
        (entry) =>
          entry.id !== bot.id && isPathInsideOrEqual(botHomeFolder(entry, botsRoot), candidate)
      )
    for (const candidate of pathsToCheck) {
      if (isForeignBotHome(candidate)) {
        throw new Error('bot_home_not_owned')
      }
    }
    if (
      workingDirectory !== undefined &&
      homeOwner &&
      !isPathInsideOrEqual(ownHomePath, workingDirectory)
    ) {
      throw new Error('bot_working_directory_requires_workspace')
    }
  }
  return { worktree, ...(workingDirectory ? { workingDirectory } : {}) }
}

export async function assertPhysicalHomeWorkingDirectory(
  bot: Pick<Bot, 'id' | 'folder' | 'folderWorkspaceId'>,
  worktree: string,
  workingDirectory: string | undefined,
  options: BotTargetValidationOptions
): Promise<void> {
  const botsRoot = options.botsRoot ?? botsRootFolder()
  const homePath = botHomeFolder(bot, botsRoot)
  const realBotsRoot = await resolvePhysicalRoot(botsRoot)
  const realOwnHome = await resolvePhysicalPathUnderRoot(botsRoot, homePath)
  const context = {
    botsRoot,
    realBotsRoot,
    ownHomePath: homePath,
    realOwnHome,
    otherBotHomePaths: (options.allBots ?? [])
      .filter((entry) => entry.id !== bot.id)
      .map((entry) => botHomeFolder(entry, botsRoot))
  }
  if (options.resolvedWorkspacePath !== undefined) {
    await assertExternalPathNotInForeignBotHome(options.resolvedWorkspacePath, context)
  }
  const candidateKey = options.resolvedWorkspaceId ?? selectorWorkspaceKey(worktree)
  if (candidateKey === folderWorkspaceKey(bot.folderWorkspaceId)) {
    if (workingDirectory !== undefined) {
      try {
        await resolvePhysicalPathUnderRoot(homePath, workingDirectory)
      } catch (error) {
        if (error instanceof Error && error.message === 'bot_home_outside_root') {
          throw new Error('bot_working_directory_requires_workspace')
        }
        throw error
      }
    }
    return
  }
  if (workingDirectory !== undefined) {
    await assertExternalPathNotInForeignBotHome(workingDirectory, context)
  }
}

/** Checks whether an existing conversation record matches `bot` and an explicit `target`. */
export function matchesBotSessionTarget(
  record: Pick<AgentSessionConversationView, 'botId' | 'provider' | 'location' | 'launchDirectory'>,
  bot: Pick<Bot, 'id' | 'agent' | 'folder' | 'folderWorkspaceId'>,
  target: BotSessionTarget,
  botsRootOrOptions?: string | BotTargetValidationOptions
): boolean {
  const opts: BotTargetValidationOptions =
    typeof botsRootOrOptions === 'string'
      ? { botsRoot: botsRootOrOptions }
      : (botsRootOrOptions ?? {})
  const botsRoot = opts.botsRoot ?? botsRootFolder()
  const validated = validateBotSessionTarget(bot, target, opts)
  const homeKey = folderWorkspaceKey(bot.folderWorkspaceId)
  const ownedByBot = record.botId
    ? record.botId === bot.id
    : record.location.workspaceId === homeKey
  if (!ownedByBot || (!opts.ignoreProvider && record.provider !== bot.agent)) {
    return false
  }
  const expectedKey = opts.resolvedWorkspaceId ?? selectorWorkspaceKey(validated.worktree)
  if (record.location.workspaceId !== expectedKey) {
    return false
  }
  if (validated.workingDirectory !== undefined) {
    const actualDir =
      record.launchDirectory ?? (expectedKey === homeKey ? botHomeFolder(bot, botsRoot) : undefined)
    return (
      actualDir !== undefined &&
      sameBotHostPath(validated.workingDirectory, actualDir, validated.workingDirectory)
    )
  }
  return record.launchDirectory === undefined
}
