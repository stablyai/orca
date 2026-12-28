import type { Stats } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Bot } from '../../../shared/bot-types'
import { BoundedMap } from '#shared/collections/bounded-map'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { isCanonicalPathContained } from '../../runtime/workspaces/task-folder/task-folder-symlink'
import type { WorkspaceLookupsPart } from '../../runtime/workspaces/catalog/workspace-lookups-part'
import type { BotProjectRuntimeEnvStore } from './bot-project-runtime-env'

const MAX_PROJECT_INSTRUCTIONS_BYTES = 32_768
/** A file changed this recently may change again within its timestamp's resolution. */
const RACY_MTIME_MS = 2_000

type ProjectInstructionsRead = { signature: string; content: string }

/** The last read of each instructions file, by canonical path: every turn of every chat bound to
 *  its Project asks, and an unchanged file answers from here without being opened. */
const projectInstructionsReads = new BoundedMap<string, ProjectInstructionsRead>({ maxEntries: 64 })

const fileSignature = (stat: Stats): string =>
  [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':')

function findBoundProject(
  bot: Pick<Bot, 'projectId'>,
  store: BotProjectRuntimeEnvStore | undefined
): Project | null {
  if (!bot.projectId || !store?.getProjects) {
    return null
  }
  return store.getProjects().find((entry) => entry.id === bot.projectId) ?? null
}

function collectProjectLocalRepos(
  project: Project,
  store: BotProjectRuntimeEnvStore | undefined
): Repo[] {
  if (!store?.getRepo) {
    return []
  }
  const seen = new Set<string>()
  const repos: Repo[] = []
  const addRepo = (repoId: string | undefined): void => {
    if (!repoId || seen.has(repoId)) {
      return
    }
    const repo = store.getRepo?.(repoId)
    if (!repo || getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
      return
    }
    seen.add(repoId)
    repos.push(repo)
  }
  for (const member of project.members ?? []) {
    addRepo(member.repoId)
  }
  for (const repoId of project.sourceRepoIds ?? []) {
    addRepo(repoId)
  }
  for (const setup of store.getProjectHostSetups?.() ?? []) {
    if (setup.projectId === project.id) {
      addRepo(setup.repoId)
    }
  }
  return repos
}

/** Primary local repo ID of a bot's bound Project (used for project-scoped MCP server lookup). */
export function getBotPrimaryProjectRepoId(
  bot: Pick<Bot, 'projectId'>,
  store: BotProjectRuntimeEnvStore | undefined
): string | null {
  const project = findBoundProject(bot, store)
  if (!project) {
    return null
  }
  return collectProjectLocalRepos(project, store)[0]?.id ?? null
}

/** Effective host-list MCP workspace key for a bot: its bound project's primary local repo ID, else `folder:<id>`. */
export function getBotMcpWorkspaceKey(
  bot: Pick<Bot, 'projectId' | 'folderWorkspaceId'>,
  store: BotProjectRuntimeEnvStore | undefined
): string {
  return getBotPrimaryProjectRepoId(bot, store) ?? folderWorkspaceKey(bot.folderWorkspaceId)
}

/** Shared resolver for a bot's host-list MCP workspace key across launch, `orca mcp connect`, and MCP tray metadata. */
export function resolveBotMcpWorkspaceKey(
  bot: Pick<Bot, 'projectId' | 'folderWorkspaceId'> | null | undefined,
  runtime: {
    parts: { catalog: Pick<WorkspaceLookupsPart, 'listRepos'> }
    listProjects?: () => readonly Project[]
    listVisibleProjectHostSetups?: () => readonly ProjectHostSetup[]
  }
): string | null {
  if (!bot) {
    return null
  }
  if (!bot.projectId || !runtime.listProjects) {
    return folderWorkspaceKey(bot.folderWorkspaceId)
  }
  const repos = runtime.parts.catalog.listRepos()
  return getBotMcpWorkspaceKey(bot, {
    getRepo: (repoId) => repos.find((entry) => entry.id === repoId),
    getProjects: () => [...(runtime.listProjects?.() ?? [])],
    getProjectHostSetups: () => [...(runtime.listVisibleProjectHostSetups?.() ?? [])]
  })
}

/** Home folder keys (`folder:<id>`) of bots whose host MCP servers are inherited from a bound project repo. */
export function listProjectBoundBotHomeKeys(runtime: {
  bots?: {
    enabled: () => boolean
    list: () => readonly Pick<Bot, 'projectId' | 'folderWorkspaceId'>[]
  }
  parts: { catalog: Pick<WorkspaceLookupsPart, 'listRepos'> }
  listProjects?: () => readonly Project[]
  listVisibleProjectHostSetups?: () => readonly ProjectHostSetup[]
}): string[] {
  if (!runtime.bots?.enabled()) {
    return []
  }
  const keys: string[] = []
  for (const bot of runtime.bots.list()) {
    const homeKey = folderWorkspaceKey(bot.folderWorkspaceId)
    if (resolveBotMcpWorkspaceKey(bot, runtime) !== homeKey) {
      keys.push(homeKey)
    }
  }
  return keys
}

export type ProjectBoundBotMcpScopesSnapshot = {
  workspaceKeys: ReadonlyMap<string, string>
  homeKeys: ReadonlySet<string>
}

export function snapshotProjectBoundBotMcpScopes(
  bots: readonly Pick<Bot, 'id' | 'projectId' | 'folderWorkspaceId'>[],
  store: BotProjectRuntimeEnvStore | undefined
): ProjectBoundBotMcpScopesSnapshot {
  const workspaceKeys = new Map<string, string>()
  const homeKeys = new Set<string>()
  for (const bot of bots) {
    if (!bot.projectId) {
      continue
    }
    const resolved = getBotMcpWorkspaceKey(bot, store)
    workspaceKeys.set(bot.id, resolved)
    const homeKey = folderWorkspaceKey(bot.folderWorkspaceId)
    if (resolved !== homeKey) {
      homeKeys.add(homeKey)
    }
  }
  return { workspaceKeys, homeKeys }
}

export function diffProjectBoundBotMcpScopes(
  previous: ProjectBoundBotMcpScopesSnapshot | null,
  next: ProjectBoundBotMcpScopesSnapshot
): { changedBotIds: string[]; homeKeysChanged: boolean } {
  if (previous === null) {
    return {
      changedBotIds: [...next.workspaceKeys.keys()],
      homeKeysChanged: next.workspaceKeys.size > 0
    }
  }
  const changedBotIds: string[] = []
  for (const [botId, key] of next.workspaceKeys) {
    if (previous.workspaceKeys.get(botId) !== key) {
      changedBotIds.push(botId)
    }
  }
  const homeKeysChanged =
    next.homeKeys.size !== previous.homeKeys.size ||
    [...next.homeKeys].some((key) => !previous.homeKeys.has(key))
  return { changedBotIds, homeKeysChanged }
}

function isLocalMemberSource(member: { sourcePath?: string; sourceHostId?: string }): boolean {
  return Boolean(
    member.sourcePath && (!member.sourceHostId || member.sourceHostId === LOCAL_EXECUTION_HOST_ID)
  )
}

/** A failed read that says nothing of what the file holds. */
const UNREAD = Symbol('unread')

/** Null where the path names nothing; UNREAD where the failure leaves that unknown. */
const missingOrUnread = (error: unknown): null | typeof UNREAD =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ? null
    : UNREAD

async function readBoundedProjectInstructions(
  primaryRootPath: string,
  instructionsPath: string
): Promise<string | null | typeof UNREAD> {
  const trimmed = instructionsPath.trim()
  if (!trimmed || path.isAbsolute(trimmed)) {
    return null
  }
  const canonicalRoot = await fs.realpath(primaryRootPath).catch(missingOrUnread)
  if (canonicalRoot === null || canonicalRoot === UNREAD) {
    return canonicalRoot
  }
  const candidatePath = path.resolve(canonicalRoot, trimmed)
  const stat = await fs.lstat(candidatePath).catch(missingOrUnread)
  if (stat === null || stat === UNREAD) {
    return stat
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return null
  }
  const canonicalCandidate = await fs.realpath(candidatePath).catch(missingOrUnread)
  if (canonicalCandidate === null || canonicalCandidate === UNREAD) {
    return canonicalCandidate
  }
  if (!isCanonicalPathContained(canonicalCandidate, canonicalRoot)) {
    return null
  }
  // Looked up only after this root's own checks, so one Project's read never answers for another.
  const signature = fileSignature(stat)
  const cached = projectInstructionsReads.get(canonicalCandidate)
  if (cached?.signature === signature) {
    return cached.content
  }
  const fh = await fs.open(canonicalCandidate, 'r').catch(missingOrUnread)
  if (fh === null || fh === UNREAD) {
    return fh
  }
  try {
    // A path swapped since the checks opens another file: only the one that passed them is read.
    const opened = await fh.stat()
    if (opened.dev !== stat.dev || opened.ino !== stat.ino) {
      return UNREAD
    }
    const buffer = Buffer.allocUnsafe(MAX_PROJECT_INSTRUCTIONS_BYTES)
    const { bytesRead } = await fh.read(buffer, 0, MAX_PROJECT_INSTRUCTIONS_BYTES, 0)
    const text = buffer.subarray(0, bytesRead).toString('utf8').trim()
    if (text.length === 0) {
      return null
    }
    const after = await fh.stat()
    if (fileSignature(after) === signature && Date.now() - after.mtimeMs > RACY_MTIME_MS) {
      projectInstructionsReads.set(canonicalCandidate, { signature, content: text })
    }
    return text
  } catch {
    return UNREAD
  } finally {
    await fh.close().catch(() => undefined)
  }
}

/** `unread`: the instructions file could not be read, so `text` leaves it out without saying it is gone. */
async function boundProjectSection(
  bot: Pick<Bot, 'projectId'>,
  store: BotProjectRuntimeEnvStore | undefined
): Promise<{ text: string; unread: boolean } | null> {
  const project = findBoundProject(bot, store)
  if (!project) {
    return null
  }
  const localRepos = collectProjectLocalRepos(project, store)
  const repoById = new Map(localRepos.map((repo) => [repo.id, repo]))

  const memberLines: string[] = []
  if (project.members && project.members.length > 0) {
    for (const member of project.members) {
      const repo = member.repoId ? repoById.get(member.repoId) : undefined
      const memberPath = repo?.path ?? (isLocalMemberSource(member) ? member.sourcePath : undefined)
      const parts = [`- **${member.displayName}** (${member.kind})`]
      if (memberPath) {
        parts.push(`at \`${memberPath}\``)
      }
      if (member.defaultBaseBranch) {
        parts.push(`(default base: \`${member.defaultBaseBranch}\`)`)
      }
      memberLines.push(parts.join(' '))
    }
  } else {
    for (const repo of localRepos) {
      memberLines.push(`- **${repo.displayName}** at \`${repo.path}\``)
    }
  }

  const sections: string[] = [
    `## Bound Project`,
    `You are bound to the Orca project **${project.displayName}**. Use this project as your default repository context when answering questions or starting workers.`
  ]
  if (memberLines.length > 0) {
    sections.push(`Repositories & folders:\n${memberLines.join('\n')}`)
  }

  let unread = false
  const instructionsPath = project.config?.instructionsPath?.trim()
  const primaryRoot =
    localRepos[0]?.path ??
    project.members?.find((member) => isLocalMemberSource(member))?.sourcePath ??
    null
  if (instructionsPath && primaryRoot) {
    const content = await readBoundedProjectInstructions(primaryRoot, instructionsPath)
    if (content === UNREAD) {
      unread = true
    } else if (content) {
      sections.push(
        `### Project Instructions (\`${instructionsPath}\`)\n<project-instructions>\n${content}\n</project-instructions>`
      )
    }
  }

  return { text: sections.join('\n\n'), unread }
}

/** Builds a concise Bound Project section (+ optional fenced instructionsPath content) for a bot session's instructions. */
export async function buildBotBoundProjectInstructions(
  bot: Pick<Bot, 'projectId'>,
  store: BotProjectRuntimeEnvStore | undefined
): Promise<string | null> {
  return (await boundProjectSection(bot, store))?.text ?? null
}

/** The section a running chat should hold now; undefined while its instructions file cannot be
 *  read, so what the chat already has stands. */
export async function currentBotBoundProjectInstructions(
  bot: Pick<Bot, 'projectId'>,
  store: BotProjectRuntimeEnvStore | undefined
): Promise<string | null | undefined> {
  const section = await boundProjectSection(bot, store)
  return section?.unread ? undefined : (section?.text ?? null)
}

export async function appendBotBoundProjectInstructions(
  base: string | null,
  bot: Pick<Bot, 'projectId'> | null,
  store: BotProjectRuntimeEnvStore | undefined
): Promise<string | null> {
  if (!base || !bot?.projectId) {
    return base
  }
  const projectBlock = await buildBotBoundProjectInstructions(bot, store)
  return projectBlock ? `${base}\n\n${projectBlock}` : base
}
