import type { NewChatPermissionSettings } from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { agentsMdBinding, matchesAgentsMdBinding } from '../../shared/bots/bot-project-agents-md'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import type { Bot } from '../../shared/bot-types'
import {
  getRepoExecutionHostId,
  isNativeLocalLocation,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { botEffectiveLaunchOptions } from './bot-start-options'
import { canDiscoverAgentsMd, readBoundedProjectInstructions } from './bot-project-agents-md'
import type { BotProjectRuntimeEnvStore } from './bot-project-runtime-env'

export type BotSessionStore = BotProjectRuntimeEnvStore & {
  getBots?: () => readonly Bot[]
  getRepos: () => readonly Repo[]
  getSettings?: () => Parameters<typeof botEffectiveLaunchOptions>[0] &
    NewChatPermissionSettings & {
      agentWorkspaceTrustEnabled?: boolean
    }
}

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
    listRepos?: () => readonly Repo[]
    listProjects?: () => readonly Project[]
    listVisibleProjectHostSetups?: () => readonly ProjectHostSetup[]
  }
): string | null {
  if (!bot) {
    return null
  }
  if (!bot.projectId || !runtime.listProjects || !runtime.listRepos) {
    return folderWorkspaceKey(bot.folderWorkspaceId)
  }
  const repos = runtime.listRepos()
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
  listRepos?: () => readonly Repo[]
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

export function currentAgentsMdBinding(bot: Pick<Bot, 'projectId'>, store: BotSessionStore) {
  const project = findBoundProject(bot, store)
  if (!project) {
    return undefined
  }
  const repos = collectProjectLocalRepos(project, store)
  return canDiscoverAgentsMd(project, repos, store)
    ? agentsMdBinding(project.id, repos[0])
    : undefined
}

type HomeLaunch = Pick<
  AgentSessionRecord,
  'sessionId' | 'location' | 'providerHandleChain' | 'forkedFrom' | 'providerSwitchedAtFence'
>

// Agents that rebuild their preamble on restart still resume the previous conversation.
function newOwnerHome(
  bot: Bot,
  record: HomeLaunch,
  rootOfSession?: (id: string) => string
): boolean {
  return (
    record.providerHandleChain.length === 0 &&
    !record.forkedFrom &&
    record.providerSwitchedAtFence === undefined &&
    isNativeLocalLocation(record.location) &&
    record.location.workspaceId === folderWorkspaceKey(bot.folderWorkspaceId) &&
    botHomeOfSession(bot, record.sessionId, rootOfSession) === 'owner'
  )
}

function projectGuidance(project: Project, localRepos: Repo[]): string {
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

  return sections.join('\n\n')
}

function projectContext(bot: Bot, store: BotSessionStore) {
  const projects = store.getProjects?.().filter((row) => row.id === bot.projectId)
  if (projects?.length !== 1) {
    return null
  }
  const [project] = projects
  const repos = collectProjectLocalRepos(project, store)
  const [primary] = repos
  return {
    projectId: project.id,
    guidance: projectGuidance(project, repos),
    root: primary?.path ?? project.members?.find(isLocalMemberSource)?.sourcePath,
    repoId: primary?.id,
    addedAt: primary?.addedAt,
    explicit: project.config?.instructionsPath?.trim() || undefined
  }
}

export async function appendBotBoundProjectInstructions(
  base: string | null,
  snapshot: Bot | null,
  getStore: () => BotSessionStore,
  record: HomeLaunch,
  rootOfSession?: (id: string) => string
): Promise<string | null> {
  if (!base || !snapshot) {
    return base
  }
  const store = getStore()
  const bot = store.getBots?.().find((entry) => entry.id === snapshot.id)
  let context = bot && projectContext(bot, store)
  if (!bot || !context) {
    return base
  }
  const source =
    !context.explicit && bot.loadProjectAgentsMd && newOwnerHome(bot, record, rootOfSession)
      ? currentAgentsMdBinding(bot, store)
      : undefined
  let file =
    context.explicit ??
    (matchesAgentsMdBinding(bot.loadProjectAgentsMd, source) ? 'AGENTS.md' : undefined)
  // Rebuild guidance from the current binding after I/O. Follow a changed explicit path at most once.
  for (let attempt = 0; attempt < 2 && file && context.root; attempt++) {
    const content = await readBoundedProjectInstructions(context.root, file, !context.explicit)
    const latest = getStore()
    const current = latest.getBots?.().find((entry) => entry.id === bot.id)
    const next = current && projectContext(current, latest)
    if (!current || !next) {
      return base
    }
    if (
      context.projectId === next.projectId &&
      context.repoId === next.repoId &&
      context.addedAt === next.addedAt &&
      context.root === next.root &&
      context.explicit === next.explicit &&
      (context.explicit ||
        (newOwnerHome(current, record, rootOfSession) &&
          matchesAgentsMdBinding(current.loadProjectAgentsMd, source) &&
          matchesAgentsMdBinding(currentAgentsMdBinding(current, latest), source)))
    ) {
      const section = content
        ? `\n\n### Project Instructions (\`${file}\`)\n<project-instructions>\n${content}\n</project-instructions>`
        : ''
      return `${base}\n\n${next.guidance}${section}`
    }
    context = next
    file = next.explicit
  }
  return `${base}\n\n${context.guidance}`
}
