import fs from 'node:fs/promises'
import path from 'node:path'
import { botProjectIds, type Bot } from '#shared/bot-types'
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

function findBoundProjects(
  bot: Pick<Bot, 'projectId' | 'projectIds'>,
  store: BotProjectRuntimeEnvStore | undefined
): Project[] {
  if (!store?.getProjects) {
    return []
  }
  const projects = store.getProjects()
  const bound: Project[] = []
  for (const projectId of botProjectIds(bot)) {
    const project = projects.find((entry) => entry.id === projectId)
    if (project) {
      bound.push(project)
    }
  }
  return bound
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

/** Primary local repo ID of the first bound Project (used for project-scoped MCP server lookup). */
export function getBotPrimaryProjectRepoId(
  bot: Pick<Bot, 'projectId' | 'projectIds'>,
  store: BotProjectRuntimeEnvStore | undefined
): string | null {
  const firstId = botProjectIds(bot)[0]
  if (!firstId || !store?.getProjects) {
    return null
  }
  const project = store.getProjects().find((entry) => entry.id === firstId)
  if (!project) {
    return null
  }
  return collectProjectLocalRepos(project, store)[0]?.id ?? null
}

/** Effective host-list MCP workspace key for a bot: its first bound Project's primary local repo ID, else `folder:<id>`. */
export function getBotMcpWorkspaceKey(
  bot: Pick<Bot, 'projectId' | 'projectIds' | 'folderWorkspaceId'>,
  store: BotProjectRuntimeEnvStore | undefined
): string {
  return getBotPrimaryProjectRepoId(bot, store) ?? folderWorkspaceKey(bot.folderWorkspaceId)
}

/** Shared resolver for a bot's host-list MCP workspace key across launch, `orca mcp connect`, and MCP tray metadata. */
export function resolveBotMcpWorkspaceKey(
  bot: Pick<Bot, 'projectId' | 'projectIds' | 'folderWorkspaceId'> | null | undefined,
  runtime: {
    parts: { catalog: Pick<WorkspaceLookupsPart, 'listRepos'> }
    listProjects?: () => readonly Project[]
    listVisibleProjectHostSetups?: () => readonly ProjectHostSetup[]
  }
): string | null {
  if (!bot) {
    return null
  }
  if (botProjectIds(bot).length === 0 || !runtime.listProjects) {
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
        list: () => readonly Pick<Bot, 'projectId' | 'projectIds' | 'folderWorkspaceId'>[]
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
  bots: readonly Pick<Bot, 'id' | 'projectId' | 'projectIds' | 'folderWorkspaceId'>[],
  store: BotProjectRuntimeEnvStore | undefined
): ProjectBoundBotMcpScopesSnapshot {
  const workspaceKeys = new Map<string, string>()
  const homeKeys = new Set<string>()
  for (const bot of bots) {
    if (botProjectIds(bot).length === 0) {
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

async function buildBoundProjectParts(
  project: Project,
  store: BotProjectRuntimeEnvStore | undefined
): Promise<{ memberLines: string[]; instructionsSection: string | null }> {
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

  const instructionsPath = project.config?.instructionsPath?.trim()
  const primaryRoot =
    localRepos[0]?.path ??
    project.members?.find((member) => isLocalMemberSource(member))?.sourcePath ??
    null
  let instructionsSection: string | null = null
  if (instructionsPath && primaryRoot) {
    const content = await readBoundedProjectInstructions(primaryRoot, instructionsPath)
    if (content) {
      instructionsSection = `### Project Instructions (\`${instructionsPath}\`)\n<project-instructions>\n${content}\n</project-instructions>`
    }
  }
  return { memberLines, instructionsSection }
}

/** Builds a concise Bound Project section (+ optional fenced instructionsPath content) for a bot session's instructions. */
export async function buildBotBoundProjectInstructions(
  bot: Pick<Bot, 'projectId' | 'projectIds'>,
  store: BotProjectRuntimeEnvStore | undefined
): Promise<string | null> {
  const projects = findBoundProjects(bot, store)
  if (projects.length === 0) {
    return null
  }
  if (projects.length === 1) {
    const project = projects[0]
    const { memberLines, instructionsSection } = await buildBoundProjectParts(project, store)
    const sections: string[] = [
      `## Bound Project`,
      `You are bound to the Orca project **${project.displayName}**. Use this project as your default repository context when answering questions or starting workers.`
    ]
    if (memberLines.length > 0) {
      sections.push(`Repositories & folders:\n${memberLines.join('\n')}`)
    }
    if (instructionsSection) {
      sections.push(instructionsSection)
    }
    return sections.join('\n\n')
  }

  const names = projects.map((project) => `**${project.displayName}**`).join(', ')
  const sections: string[] = [
    `## Bound Projects`,
    `You are bound to the Orca projects ${names}. Use these projects as your default repository context when answering questions or starting workers.`
  ]
  for (const project of projects) {
    const { memberLines, instructionsSection } = await buildBoundProjectParts(project, store)
    const block: string[] = [`### ${project.displayName}`]
    if (memberLines.length > 0) {
      block.push(`Repositories & folders:\n${memberLines.join('\n')}`)
    }
    if (instructionsSection) {
      block.push(instructionsSection)
    }
    sections.push(block.join('\n\n'))
  }
  return sections.join('\n\n')
}

export async function appendBotBoundProjectInstructions(
  base: string | null,
  bot: Pick<Bot, 'projectId' | 'projectIds'> | null,
  store: BotProjectRuntimeEnvStore | undefined
): Promise<string | null> {
  if (!base || !bot || botProjectIds(bot).length === 0) {
    return base
  }
  const projectBlock = await buildBotBoundProjectInstructions(bot, store)
  return projectBlock ? `${base}\n\n${projectBlock}` : base
}
