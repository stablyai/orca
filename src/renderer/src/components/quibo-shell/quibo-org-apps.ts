import { maybeSameRemote, remoteKey } from '../../../../packages/quibo/src/workers/worker-org'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type {
  QuiboOrgSnapshot,
  QuiboProjectSummary
} from '../../../../shared/quibo/control-room-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { QuiboComputerSession } from './quibo-computer-sessions'
import { sessionTicketSlug } from './quibo-session-ticket'
import type { QuiboComputerOption } from './quibo-shell-types'

export type QuiboApp = {
  id: string
  name: string
  /** Where the code is, when the engine says so: a remote (`host/path`) or a folder. */
  location: string | null
  /** Workspaces with a running terminal, as the sidebar counts them. */
  liveSessions: number
  waitingSessions: number
  /** Null when no repository on the selected computer is this app. */
  repoId: string | null
  /** That repository; ids may repeat across computers. */
  repo: Repo | null
  /** The workspace that opening the app shows; null when none is open. */
  worktreeId: string | null
}

export type QuiboOrgApps = {
  apps: readonly QuiboApp[]
  loading: boolean
  /** Computers whose list is missing or may be out of date. */
  unread: readonly string[]
}

export type QuiboAppSessions = {
  repos: readonly Repo[]
  worktreesByRepo: Readonly<Record<string, readonly Worktree[]>>
  waitingSlugs: ReadonlySet<string>
  sessions: readonly Pick<QuiboComputerSession, 'id' | 'hostId' | 'live'>[]
}

/** One computer's reading of the active organisation. */
export type QuiboOrgAppsReading = {
  name: string
  snapshot: QuiboOrgSnapshot | null
  state: 'ready' | 'loading' | 'offline'
}

const sameName = (left: string, right: string): boolean =>
  left.trim().toLowerCase() === right.trim().toLowerCase()

/** Whether the repository is the project: for certain, only by its name, or not at all. */
function matchRepo(project: QuiboProjectSummary, repo: Repo): 'certain' | 'name' | null {
  const identity = repo.gitRemoteIdentity
  const projectRemote = project.repo?.remote
  const repoRemote = remoteKey(identity?.remoteUrl ?? '')
  if (projectRemote && repoRemote) {
    if (maybeSameRemote(projectRemote, repoRemote)) {
      return 'certain'
    }
    // Why: a fork is known here by its upstream only, so a different one does not rule it out.
    if (identity?.remoteName !== 'upstream') {
      return null
    }
  }
  const path = project.repo?.path
  if (
    path &&
    normalizeRuntimePathForComparison(path) === normalizeRuntimePathForComparison(repo.path)
  ) {
    return 'certain'
  }
  return sameName(project.name, repo.displayName) ? 'name' : null
}

function projectRepos(project: QuiboProjectSummary, repos: readonly Repo[]): Repo[] {
  const matches = repos.map((repo) => ({ repo, match: matchRepo(project, repo) }))
  const best = matches.some(({ match }) => match === 'certain') ? 'certain' : 'name'
  return matches.filter(({ match }) => match === best).map(({ repo }) => repo)
}

function buildApp(
  { id, name, repo: location }: Pick<QuiboProjectSummary, 'id' | 'name' | 'repo'>,
  repos: readonly Repo[],
  { worktreesByRepo, waitingSlugs, sessions }: QuiboAppSessions
): QuiboApp {
  const isWaiting = (worktree: Worktree): boolean =>
    waitingSlugs.has(sessionTicketSlug(worktree) ?? '')
  const perRepo = repos.map((repo) => {
    const hostId = getRepoExecutionHostId(repo)
    const running = new Set(
      sessions.filter((session) => session.live && session.hostId === hostId).map(({ id }) => id)
    )
    // Two computers may list one repository id.
    const own = (worktreesByRepo[repo.id] ?? []).filter(
      (worktree) => getWorktreeExecutionHostId(worktree, repo) === hostId
    )
    return {
      open: own.filter(({ isArchived }) => !isArchived),
      // An archived workspace can still have a running terminal.
      live: own.filter((worktree) => running.has(worktree.id) && !isWaiting(worktree)).length
    }
  })
  const open = perRepo.flatMap((entry) => entry.open)
  return {
    id,
    name,
    location: location?.remote ?? location?.path ?? null,
    liveSessions: perRepo.reduce((sum, { live }) => sum + live, 0),
    waitingSessions: open.filter(isWaiting).length,
    repoId: repos[0]?.id ?? null,
    repo: repos[0] ?? null,
    worktreeId: open[0]?.id ?? null
  }
}

function sameProject(left: QuiboProjectSummary, right: QuiboProjectSummary): boolean {
  const leftRemote = left.repo?.remote
  const rightRemote = right.repo?.remote
  return leftRemote && rightRemote
    ? maybeSameRemote(leftRemote, rightRemote)
    : sameName(left.name, right.name)
}

/** Every computer's projects, each once; one engine's own projects are never merged. */
function mergeProjects(snapshots: readonly QuiboOrgSnapshot[]): QuiboProjectSummary[] {
  const merged: QuiboProjectSummary[] = []
  for (const [index, { projects }] of snapshots.entries()) {
    const known = [...merged]
    for (const project of projects) {
      const at = known.findIndex((other) => sameProject(other, project))
      if (at === -1) {
        const taken = known.some(({ id }) => id === project.id)
        merged.push(taken ? { ...project, id: `${index}:${project.id}` } : project)
      } else if (!merged[at].repo?.remote && project.repo) {
        merged[at] = { ...merged[at], repo: project.repo }
      }
    }
  }
  return merged
}

function missesProjects({ state, snapshot }: QuiboOrgAppsReading): boolean {
  if (state !== 'ready' || !snapshot) {
    return state === 'offline'
  }
  // An older host reports a failed read as an empty list.
  return snapshot.unread ? snapshot.unread.includes('projects') : snapshot.projects.length === 0
}

/** The organisation's own projects; a repository only adds its sessions, never an entry. */
export function buildOrgApps(
  readings: readonly QuiboOrgAppsReading[],
  sessions: QuiboAppSessions
): QuiboOrgApps {
  const projects = mergeProjects(readings.flatMap(({ snapshot }) => (snapshot ? [snapshot] : [])))
  return {
    apps: projects.map((project) =>
      buildApp(project, projectRepos(project, sessions.repos), sessions)
    ),
    loading: readings.some(({ state }) => state === 'loading'),
    unread: readings.filter(missesProjects).map(({ name }) => name)
  }
}

// The home-folder pseudo-project ("Home", "Home 16", "Home-abc123") is not a repository.
export function isHomeFolderRepo(name: string): boolean {
  return /^home([\s-]+[\w-]+)?$/i.test(name.trim())
}

/** Without an organisation: every repository, once by name. */
export function buildRepoApps(sessions: QuiboAppSessions): QuiboApp[] {
  const repos = sessions.repos.filter(({ displayName }) => !isHomeFolderRepo(displayName))
  const byName = new Map(repos.map((repo) => [repo.displayName, repo]))
  return [...byName].map(([name, repo]) => buildApp({ id: repo.id, name }, [repo], sessions))
}

/** The repositories stored on the selected computer, or every one in All Machines. */
export function reposOnComputer(repos: readonly Repo[], computer: QuiboComputerOption): Repo[] {
  if (computer.isAllMachines) {
    return [...repos]
  }
  const hostId =
    computer.target.kind === 'environment'
      ? toRuntimeExecutionHostId(computer.target.environmentId)
      : LOCAL_EXECUTION_HOST_ID
  return repos.filter((repo) => getRepoExecutionHostId(repo) === hostId)
}
