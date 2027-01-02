import fs from 'node:fs/promises'
import path from 'node:path'
import type { Bot } from '../../../shared/bot-types'
import {
  collectProjectRepoIds,
  findProjectBot,
  findProjectBotForFolderWorkspace,
  findProjectIdForRepo,
  isProjectOwnedBot,
  resolveProjectBotWorkingDirectory
} from '../../../shared/bots/workspaces/project-bot'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { Project, ProjectHostSetup } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '../../../shared/worktree/id'
import { areHostBotsEnabled } from '../access/bot-team-policy'
import { isChatFolder } from '../../runtime/agent-session/records/agent-session-passive-read-folder'
import { isCanonicalPathContained } from '../../runtime/workspaces/task-folder/task-folder-symlink'
import type { WorkspaceLookupsPart } from '../../runtime/workspaces/catalog/workspace-lookups-part'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-path-blocked-distro'
import type { BotProjectRuntimeEnvStore } from './bot-project-runtime-env'

const MAX_PROJECT_INSTRUCTIONS_BYTES = 32_768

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
  parts: {
    bots: {
      records: {
        enabled: () => boolean
        list: () => readonly Pick<Bot, 'projectId' | 'folderWorkspaceId'>[]
      }
    }
    catalog: Pick<WorkspaceLookupsPart, 'listRepos'>
  }
  listProjects?: () => readonly Project[]
  listVisibleProjectHostSetups?: () => readonly ProjectHostSetup[]
}): string[] {
  if (!runtime.parts.bots.records.enabled()) {
    return []
  }
  const keys: string[] = []
  for (const bot of runtime.parts.bots.records.list()) {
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

async function readBoundedProjectInstructions(
  primaryRootPath: string,
  instructionsPath: string
): Promise<string | null> {
  const trimmed = instructionsPath.trim()
  if (!trimmed || path.isAbsolute(trimmed)) {
    return null
  }
  const canonicalRoot = await fs.realpath(primaryRootPath).catch(() => null)
  if (!canonicalRoot) {
    return null
  }
  const candidatePath = path.resolve(canonicalRoot, trimmed)
  const stat = await fs.lstat(candidatePath).catch(() => null)
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
    return null
  }
  const canonicalCandidate = await fs.realpath(candidatePath).catch(() => null)
  if (!canonicalCandidate || !isCanonicalPathContained(canonicalCandidate, canonicalRoot)) {
    return null
  }
  const fh = await fs.open(canonicalCandidate, 'r').catch(() => null)
  if (!fh) {
    return null
  }
  try {
    const buffer = Buffer.allocUnsafe(MAX_PROJECT_INSTRUCTIONS_BYTES)
    const { bytesRead } = await fh.read(buffer, 0, MAX_PROJECT_INSTRUCTIONS_BYTES, 0)
    const text = buffer.subarray(0, bytesRead).toString('utf8').trim()
    return text.length > 0 ? text : null
  } catch {
    return null
  } finally {
    await fh.close().catch(() => undefined)
  }
}

/** Builds a concise Bound Project section (+ optional fenced instructionsPath content) for a bot session's instructions. */
export async function buildBotBoundProjectInstructions(
  bot: Pick<Bot, 'projectId'>,
  store: BotProjectRuntimeEnvStore | undefined
): Promise<string | null> {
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

  const instructionsPath = project.config?.instructionsPath?.trim()
  const primaryRoot =
    localRepos[0]?.path ??
    project.members?.find((member) => isLocalMemberSource(member))?.sourcePath ??
    null
  if (instructionsPath && primaryRoot) {
    const content = await readBoundedProjectInstructions(primaryRoot, instructionsPath)
    if (content) {
      sections.push(
        `### Project Instructions (\`${instructionsPath}\`)\n<project-instructions>\n${content}\n</project-instructions>`
      )
    }
  }

  return sections.join('\n\n')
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

/** Resolves a local Project Bot's runtime session CWD to its bound Project's primary checkout/folder,
 *  falling back to null (bot home folder) when unavailable, remote/SSH, offline WSL, or missing on disk. */
export async function resolveProjectBotSessionCwd(
  bot: Pick<Bot, 'projectId' | 'projectOwned'> & Partial<Pick<Bot, 'hostId'>>,
  store: (BotProjectRuntimeEnvStore & { getRepos?: () => readonly Repo[] }) | undefined,
  options?: {
    isDirectory?: (candidate: string) => Promise<boolean>
    isBlockedWslPath?: (candidate: string) => Promise<boolean>
  }
): Promise<string | null> {
  if (!isProjectOwnedBot(bot) || !store?.getProjects) {
    return null
  }
  const projects = store.getProjects()
  const project = projects.find((entry) => entry.id === bot.projectId)
  if (!project) {
    return null
  }
  const projectHostSetups = store.getProjectHostSetups?.() ?? []
  const repos: Repo[] = store.getRepos
    ? [...store.getRepos()]
    : collectProjectRepoIds(project, projectHostSetups, LOCAL_EXECUTION_HOST_ID)
        .map((id) => store.getRepo?.(id))
        .filter((repo): repo is Repo => repo !== undefined)
  const candidate = resolveProjectBotWorkingDirectory({
    bot: { ...bot, hostId: LOCAL_EXECUTION_HOST_ID },
    projects,
    projectHostSetups,
    repos,
    hostId: LOCAL_EXECUTION_HOST_ID
  })
  if (!candidate) {
    return null
  }
  const isBlockedWslPath =
    options?.isBlockedWslPath ??
    (process.platform === 'win32'
      ? async (folder: string) => (await blockedWslDistroForPath(folder)) !== null
      : async () => false)
  if (await isBlockedWslPath(candidate).catch(() => true)) {
    return null
  }
  const isDirectory = options?.isDirectory ?? ((folder: string) => isChatFolder(folder))
  return (await isDirectory(candidate).catch(() => false)) ? candidate : null
}

export type ProjectBotWorkspaceStore = {
  getSettings?: () => { botsEnabled?: boolean } | undefined
  getBots?: () => readonly Bot[]
  getRepo?: (repoId: string) => Repo | undefined
  getRepos?: () => readonly Repo[]
  getProjects?: () => readonly Project[]
  getProjectHostSetups?: () => readonly ProjectHostSetup[]
  getFolderWorkspace?: (
    id: string
  ) =>
    | Pick<FolderWorkspace, 'id' | 'projectId' | 'botOwner' | 'connectionId' | 'executionHostId'>
    | undefined
}

/** Resolves the local Project Bot that owns a local Git worktree or non-bot Project folder workspace; null elsewhere. */
export function resolveProjectBotForWorkspace(args: {
  workspaceId: string | null | undefined
  executionHostId?: ExecutionHostId
  store: ProjectBotWorkspaceStore | null | undefined
  groupHomeIds?: readonly string[]
}): Bot | null {
  const { workspaceId, executionHostId, store } = args
  if (
    !store ||
    !workspaceId ||
    isFloatingWorkspaceId(workspaceId) ||
    !areHostBotsEnabled(store.getSettings?.()) ||
    (executionHostId && executionHostId !== LOCAL_EXECUTION_HOST_ID)
  ) {
    return null
  }
  const bots = store.getBots?.() ?? []
  if (bots.length === 0) {
    return null
  }
  const projects = store.getProjects?.() ?? []
  const projectHostSetups = store.getProjectHostSetups?.() ?? []
  let projectBot: Bot | null = null

  const parsed = parseWorkspaceKey(workspaceId)
  if (parsed?.type === 'folder') {
    if (
      bots.some((entry) => entry.folderWorkspaceId === parsed.folderWorkspaceId) ||
      args.groupHomeIds?.includes(parsed.folderWorkspaceId)
    ) {
      return null
    }
    const folderWorkspace = store.getFolderWorkspace?.(parsed.folderWorkspaceId)
    if (
      !folderWorkspace ||
      folderWorkspace.connectionId ||
      (folderWorkspace.executionHostId &&
        folderWorkspace.executionHostId !== LOCAL_EXECUTION_HOST_ID)
    ) {
      return null
    }
    projectBot = findProjectBotForFolderWorkspace({ folderWorkspace, bots })
  } else {
    const worktree = splitWorktreeId(workspaceId)
    if (!worktree?.repoId) {
      return null
    }
    const repo =
      store.getRepo?.(worktree.repoId) ??
      store.getRepos?.().find((entry) => entry.id === worktree.repoId)
    if (!repo || getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
      return null
    }
    const projectId = findProjectIdForRepo(repo, projects, projectHostSetups)
    if (!projectId) {
      return null
    }
    projectBot = findProjectBot(bots, projectId, LOCAL_EXECUTION_HOST_ID)
  }

  return projectBot && projectBot.hostId === LOCAL_EXECUTION_HOST_ID ? projectBot : null
}

/** True when `location` is either `bot`'s own home folder or a local Project worktree/folder owned by `bot`. */
export function isWorkspaceOwnedByProjectBot(
  bot: Pick<Bot, 'id' | 'folderWorkspaceId' | 'projectId' | 'projectOwned' | 'hostId'>,
  location: { workspaceId: string; executionHostId?: ExecutionHostId },
  store: ProjectBotWorkspaceStore | null | undefined,
  groupHomeIds?: readonly string[]
): boolean {
  if (folderWorkspaceKey(bot.folderWorkspaceId) === location.workspaceId) {
    return true
  }
  if (!isProjectOwnedBot(bot)) {
    return false
  }
  return (
    resolveProjectBotForWorkspace({
      workspaceId: location.workspaceId,
      executionHostId: location.executionHostId,
      store,
      groupHomeIds
    })?.id === bot.id
  )
}
