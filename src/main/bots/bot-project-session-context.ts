import fs from 'node:fs/promises'
import path from 'node:path'
import type { Bot } from '../../shared/bot-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { McpLaunchWorkspace } from '../mcp-servers/mcp-host-list-launch'
import { isCanonicalPathContained } from '../runtime/workspaces/task-folder/task-folder-symlink'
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
  return collectProjectLocalRepos(project, store)[0]?.id ?? project.sourceRepoIds[0] ?? null
}

/**
 * Shared resolver for a bot's host-list MCP workspace scope: its own home folder first,
 * falling back to its bound project's primary repo.
 */
export function resolveBotMcpWorkspace(
  bot: Pick<Bot, 'folderWorkspaceId' | 'projectId'> | null | undefined,
  store: BotProjectRuntimeEnvStore | undefined
): McpLaunchWorkspace {
  if (!bot) {
    return { key: null }
  }
  const key = bot.folderWorkspaceId ? folderWorkspaceKey(bot.folderWorkspaceId) : null
  const fallbackKey = getBotPrimaryProjectRepoId(bot, store)
  return fallbackKey ? { key, fallbackKey } : { key }
}

/** Shared resolver for runtime callers (`orca mcp connect`, MCP tray metadata). */
export function resolveBotMcpWorkspaceFromRuntime(
  bot: Pick<Bot, 'folderWorkspaceId' | 'projectId'> | null | undefined,
  runtime: {
    listRepos?: () => readonly Repo[]
    listProjects?: () => readonly Project[]
    listVisibleProjectHostSetups?: () => readonly ProjectHostSetup[]
  }
): McpLaunchWorkspace {
  if (!bot) {
    return { key: null }
  }
  if (!bot.projectId || !runtime.listProjects || !runtime.listRepos) {
    return resolveBotMcpWorkspace(bot, undefined)
  }
  const repos = runtime.listRepos()
  return resolveBotMcpWorkspace(bot, {
    getRepo: (repoId) => repos.find((entry) => entry.id === repoId),
    getProjects: () => [...(runtime.listProjects?.() ?? [])],
    getProjectHostSetups: () => [...(runtime.listVisibleProjectHostSetups?.() ?? [])]
  })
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
