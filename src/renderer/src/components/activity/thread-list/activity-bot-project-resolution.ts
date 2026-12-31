import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Bot } from '#shared/bot-types'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'
import { selectBotWorkspaceIdsKey } from '../inbox/activity-inbox-bot-workspace'

export type ActivityBotProjectGroup = {
  key: string
  label: string
  repoIds: readonly string[]
}

function collectProjectRepoIds(
  project: Project,
  projectHostSetups: readonly ProjectHostSetup[],
  repoMap: ReadonlyMap<string, Repo>
): string[] {
  const repoIds: string[] = []
  const seen = new Set<string>()
  const add = (repoId: string | undefined) => {
    const trimmed = repoId?.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      repoIds.push(trimmed)
    }
  }
  if (repoMap.has(project.id)) {
    add(project.id)
  }
  for (const repoId of project.sourceRepoIds) {
    add(repoId)
  }
  for (const member of project.members ?? []) {
    add(member.repoId)
  }
  for (const setup of projectHostSetups) {
    if (setup.projectId === project.id) {
      add(setup.repoId)
    }
  }
  return repoIds
}

function pickCanonicalProjectRepo(
  bot: Pick<Bot, 'hostId'>,
  project: Project,
  projectHostSetups: readonly ProjectHostSetup[],
  repoIds: readonly string[],
  repoMap: ReadonlyMap<string, Repo>
): Repo | null {
  for (const setup of projectHostSetups) {
    if (setup.projectId === project.id && setup.hostId === bot.hostId) {
      const repo = repoMap.get(setup.repoId)
      if (repo) {
        return repo
      }
    }
  }
  for (const repoId of repoIds) {
    const repo = repoMap.get(repoId)
    if (repo && getRepoExecutionHostId(repo) === bot.hostId) {
      return repo
    }
  }
  const byProjectId = repoMap.get(project.id)
  if (byProjectId) {
    return byProjectId
  }
  for (const repoId of repoIds) {
    const repo = repoMap.get(repoId)
    if (repo) {
      return repo
    }
  }
  return null
}

/** Resolve the Activity project group (and matching repo IDs) for a bot's bound project. */
export function resolveBotProjectGroup(args: {
  bot: Pick<Bot, 'hostId' | 'projectId'>
  projects: readonly Project[]
  projectHostSetups: readonly ProjectHostSetup[]
  repoMap: ReadonlyMap<string, Repo>
}): ActivityBotProjectGroup | null {
  const projectId = args.bot.projectId?.trim()
  if (!projectId) {
    return null
  }
  const project = args.projects.find((entry) => entry.id === projectId) ?? null
  if (!project) {
    return null
  }
  const repoIds = collectProjectRepoIds(project, args.projectHostSetups, args.repoMap)
  const repo = pickCanonicalProjectRepo(
    args.bot,
    project,
    args.projectHostSetups,
    repoIds,
    args.repoMap
  )
  if (repo) {
    return { key: `project:${repo.id}`, label: repo.displayName, repoIds }
  }
  if (project.displayName.trim()) {
    return { key: `project-record:${project.id}`, label: project.displayName, repoIds }
  }
  return null
}

/** Resolve a bot thread's Activity project group, falling back to the shared Bots group when unbound. */
export function resolveActivityBotProjectFallback(args: {
  bot: Pick<Bot, 'hostId' | 'projectId'>
  projects: readonly Project[]
  projectHostSetups: readonly ProjectHostSetup[]
  repoMap: ReadonlyMap<string, Repo>
  t?: Translate
}): { key: string; label: string } {
  const resolved = resolveBotProjectGroup(args)
  if (resolved) {
    return { key: resolved.key, label: resolved.label }
  }
  return {
    key: 'project:bots',
    label: (args.t ?? translate)('bots.section.title', 'Bots')
  }
}

let lastBotProjectGroupKey: {
  bots: readonly Bot[]
  workspaceKey: string
  projects: readonly Project[]
  projectHostSetups: readonly ProjectHostSetup[]
  repos: readonly Repo[]
  key: string
} | null = null

/** Stable primitive key covering bot workspace ownership and bound project/repo resolution. */
export function selectBotProjectGroupKey(
  state: AppState,
  statuses: RuntimeStatuses,
  bots: readonly Bot[]
): string {
  if (bots.length === 0) {
    return ''
  }
  const workspaceKey = selectBotWorkspaceIdsKey(state, statuses, bots)
  const last = lastBotProjectGroupKey
  if (
    last?.bots === bots &&
    last.workspaceKey === workspaceKey &&
    last.projects === state.projects &&
    last.projectHostSetups === state.projectHostSetups &&
    last.repos === state.repos
  ) {
    return last.key
  }
  const repoMap = new Map(state.repos.map((repo) => [repo.id, repo]))
  const botSignatures: string[] = []
  for (const bot of bots) {
    const resolved = resolveBotProjectGroup({
      bot,
      projects: state.projects,
      projectHostSetups: state.projectHostSetups,
      repoMap
    })
    botSignatures.push(
      `${bot.id}\u0000${bot.hostId}\u0000${bot.projectId ?? ''}\u0000${resolved?.key ?? ''}\u0000${resolved?.label ?? ''}\u0000${resolved ? [...resolved.repoIds].sort().join(',') : ''}`
    )
  }
  botSignatures.sort()
  const key = `${workspaceKey}\u0002${botSignatures.join('\u0001')}`
  lastBotProjectGroupKey = {
    bots,
    workspaceKey,
    projects: state.projects,
    projectHostSetups: state.projectHostSetups,
    repos: state.repos,
    key
  }
  return key
}
