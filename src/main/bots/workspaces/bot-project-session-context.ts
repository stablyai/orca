import fs from 'node:fs/promises'
import path from 'node:path'
import type { Bot } from '../../../shared/bot-types'
import {
  matchProjectsBySelector,
  resolveBotLinkedProjects,
  resolveProjectFolders
} from '#shared/bots/projects/bot-linked-projects'
import { quotePosixShellUnlessPlain } from '#shared/shell/launch/shell-argument-quoting'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { isCanonicalPathContained } from '../../runtime/workspaces/task-folder/task-folder-symlink'
import type { WorkspaceLookupsPart } from '../../runtime/workspaces/catalog/workspace-lookups-part'
import { botProjectCatalogFromStore } from '../projects/bot-project-catalog'
import type { BotProjectRuntimeEnvStore } from './bot-project-runtime-env'

const MAX_PROJECT_INSTRUCTIONS_BYTES = 32_768
const MAX_LINKED_PROJECT_INSTRUCTIONS_BYTES = 32_768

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
  instructionsPath: string,
  maxBytes = MAX_PROJECT_INSTRUCTIONS_BYTES
): Promise<string | null> {
  const trimmed = instructionsPath.trim()
  if (!trimmed || path.isAbsolute(trimmed) || maxBytes <= 0) {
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
    const buffer = Buffer.allocUnsafe(maxBytes)
    const { bytesRead } = await fh.read(buffer, 0, maxBytes, 0)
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

/** A stable key for the bot's linked project references and the catalog state that shapes them. */
export function botLinkedProjectsKey(
  bot: Pick<Bot, 'linkedProjects'>,
  store?: BotProjectRuntimeEnvStore
): string {
  const links = bot.linkedProjects ?? []
  if (links.length === 0 || !store?.getProjects) {
    return JSON.stringify(links)
  }
  const catalog = botProjectCatalogFromStore(store)
  const resolved = resolveBotLinkedProjects(bot, catalog, LOCAL_EXECUTION_HOST_ID)
  return JSON.stringify({
    links,
    projects: catalog.projects.map((project) => ({
      id: project.id,
      displayName: project.displayName,
      instructionsPath: project.config?.instructionsPath?.trim() ?? ''
    })),
    resolved: resolved.map((link) => ({
      projectId: link.projectId,
      displayName: link.displayName,
      status: link.status,
      folders: link.folders.map((folder) => ({
        hostId: folder.hostId,
        path: folder.path,
        displayName: folder.displayName,
        workspaceSelector: folder.workspaceSelector
      }))
    }))
  })
}

/** Linked Folder Projects: their resolved folders, reusable worker workspaces and project instructions. */
export async function buildBotLinkedFolderProjectsInstructions(
  bot: Pick<Bot, 'linkedProjects'>,
  store: BotProjectRuntimeEnvStore | undefined
): Promise<string | null> {
  if (!store?.getProjects || (bot.linkedProjects?.length ?? 0) === 0) {
    return null
  }
  const catalog = botProjectCatalogFromStore(store)
  const links = resolveBotLinkedProjects(bot, catalog, LOCAL_EXECUTION_HOST_ID)
  if (links.length === 0) {
    return null
  }
  const projectById = new Map(catalog.projects.map((project) => [project.id, project]))
  const sections: string[] = [
    '## Linked Folder Projects',
    'These existing Folder Projects are linked to you. When the owner or a task names one, pick it here and run workers in its existing folder with the listed `--worktree` selector. Do not create Git checkouts or write bot files in these folders.'
  ]
  let instructionBudget = MAX_LINKED_PROJECT_INSTRUCTIONS_BYTES
  for (const link of links) {
    if (link.status === 'unresolved') {
      const saved = link.savedFolders.map((folder) => `\`${folder.path}\``).join(', ')
      sections.push(
        `### ${link.displayName}\nUnresolved on this computer${saved ? ` (was at ${saved})` : ''}; relink it in the bot's settings before running a task there.`
      )
      continue
    }
    const folders = link.folders.filter(
      (folder) => folder.kind === 'folder' && folder.hostId === LOCAL_EXECUTION_HOST_ID
    )
    if (folders.length === 0) {
      sections.push(
        `### ${link.displayName}\nNo folders are registered for this project on this computer.`
      )
      continue
    }
    const project = projectById.get(link.projectId)
    const aliasMatches = project ? matchProjectsBySelector(link.displayName, catalog.projects) : []
    const uniqueAlias =
      project !== undefined &&
      aliasMatches.length === 1 &&
      aliasMatches[0]?.id === project.id &&
      resolveProjectFolders(project, catalog).filter((folder) => folder.kind === 'folder')
        .length === 1
    const singleFolder = folders.length === 1
    const alias =
      singleFolder && uniqueAlias ? quotePosixShellUnlessPlain(`project:${link.displayName}`) : null
    const lines = folders.map((folder) => {
      if (!folder.workspaceSelector) {
        return `- ${folder.displayName}: \`${folder.path}\` — no reusable folder workspace on this computer`
      }
      const selector = quotePosixShellUnlessPlain(folder.workspaceSelector)
      return `- ${folder.displayName}: \`${folder.path}\` — run workers with \`--worktree ${selector}\`${alias ? ` (or \`--worktree ${alias}\`)` : ''}`
    })
    sections.push(`### ${link.displayName}\n${lines.join('\n')}`)
    const instructionsPath = project?.config?.instructionsPath?.trim()
    const primaryFolder = folders.find((folder) => folder.hostId === LOCAL_EXECUTION_HOST_ID)
    if (instructionsPath && primaryFolder && instructionBudget > 0) {
      const content = await readBoundedProjectInstructions(
        primaryFolder.path,
        instructionsPath,
        instructionBudget
      )
      if (content) {
        instructionBudget -= Buffer.byteLength(content, 'utf8')
        sections.push(
          `#### Project Instructions (\`${instructionsPath}\`)\n<project-instructions>\n${content}\n</project-instructions>`
        )
      }
    }
  }
  return sections.join('\n\n')
}

export async function appendBotBoundProjectInstructions(
  base: string | null,
  bot: (Pick<Bot, 'projectId'> & Partial<Pick<Bot, 'linkedProjects'>>) | null,
  store: BotProjectRuntimeEnvStore | undefined,
  options?: { linkedProjectsSection?: string | null }
): Promise<string | null> {
  if (!bot) {
    return base
  }
  const blocks: string[] = []
  if (bot.projectId) {
    const projectBlock = await buildBotBoundProjectInstructions(bot, store)
    if (projectBlock) {
      blocks.push(projectBlock)
    }
  }
  const linkedBlock =
    options && 'linkedProjectsSection' in options
      ? (options.linkedProjectsSection ?? null)
      : await buildBotLinkedFolderProjectsInstructions(
          { linkedProjects: bot.linkedProjects },
          store
        )
  if (linkedBlock) {
    blocks.push(linkedBlock)
  }
  if (blocks.length === 0) {
    return base
  }
  const block = blocks.join('\n\n')
  return base ? `${base}\n\n${block}` : block
}
