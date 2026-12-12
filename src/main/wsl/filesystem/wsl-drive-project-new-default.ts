/**
 * A brand-new project on a Windows drive (`C:\…`) added while the global default runtime is WSL
 * runs on Windows once WSL hosts take new work: Orca no longer creates WSL-runtime Windows-drive
 * projects (the bridge is going away). The repo id is queued for a one-time notice, which offers
 * "Keep on C:\, run agents in <distro>" on the WSL host, so the WSL intent is never dropped
 * silently. With WSL hosts off there is no host to point to, so nothing changes.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import {
  normalizeGlobalWindowsRuntimeDefault,
  type LocalWindowsRuntimePreference
} from '../../../shared/execution-host/project-runtime-preference'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Project } from '../../../shared/project/project-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import { isForeignLink } from '../../git/worktrees/removal/worktree-prune-guard'
import { wslHostsOptedIn } from '../host-lifecycle/wsl-host-gate'
import { getWslHostService } from '../host-lifecycle/wsl-host-service-instance'
import {
  driveLetterToLookUp,
  freshDriveLocality,
  knownDriveLocality,
  type DriveLocality,
  type DriveLookup
} from './wsl-drive-project-drive-locality'

export type NewWindowsDriveProjectDefaultArgs = {
  platform: string
  repo: Pick<Repo, 'path' | 'kind' | 'executionHostId' | 'connectionId'>
  globalWindowsRuntimeDefault: unknown
  /** `gitdir` links of the repo's linked worktrees; null when they can't be read. */
  readWorktreeLinks: (repoPath: string) => string[] | null
  /** Only a drive known to be this computer's is pinned; one mapped into a distro is that distro's files. */
  driveLocality: (path: string) => DriveLocality
}

/** A local Git repo on a Windows drive (`C:\…`): the only kind the WSL Git router can move. */
export function isWindowsDriveLocalGitRepo(
  repo: Pick<Repo, 'path' | 'kind' | 'executionHostId' | 'connectionId'>
): boolean {
  return (
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
    !isFolderRepo(repo) &&
    /^[A-Za-z]:[\\/]/.test(repo.path)
  )
}

export function newWindowsDriveProjectRuntimePreference(
  args: NewWindowsDriveProjectDefaultArgs
): LocalWindowsRuntimePreference | null {
  const { repo } = args
  if (
    args.platform !== 'win32' ||
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    !/^[A-Za-z]:[\\/]/.test(repo.path) ||
    args.driveLocality(repo.path) !== 'windows'
  ) {
    return null
  }
  const globalDefault = normalizeGlobalWindowsRuntimeDefault(args.globalWindowsRuntimeDefault)
  if (globalDefault.kind !== 'wsl') {
    return null
  }
  if (!isFolderRepo(repo)) {
    // WSL Git wrote Linux-path links that Windows Git can't follow: such a repo was made in WSL and
    // keeps inheriting it, like the conversion preflight that refuses these.
    const links = args.readWorktreeLinks(repo.path)
    if (!links || links.some((link) => isForeignLink(link, false))) {
      return null
    }
  }
  // Pinned, so the legacy WSL default never reaches it, now or after a later change.
  return { kind: 'windows-host' }
}

type NewDriveState = {
  projects: Pick<Project, 'sourceRepoIds' | 'localWindowsRuntimePreference'>[]
  settings: Pick<
    GlobalSettings,
    'localWindowsRuntimeDefault' | 'experimentalWslHosts' | 'wslRuntimeRetiredNoticeRepoIds'
  >
}
type NewDriveRepo = NewWindowsDriveProjectDefaultArgs['repo'] & Pick<Repo, 'id'>
export type NewDriveEnv = Pick<
  NewWindowsDriveProjectDefaultArgs,
  'platform' | 'readWorktreeLinks' | 'driveLocality'
> & { wslHostsTakeNewWork: () => boolean }

function planNewWindowsDriveProjectDefault(
  state: NewDriveState,
  repo: NewDriveRepo,
  env: NewDriveEnv
): {
  project: NewDriveState['projects'][number]
  preference: LocalWindowsRuntimePreference
} | null {
  const project = state.projects.find((entry) => entry.sourceRepoIds.includes(repo.id))
  if (!project || project.localWindowsRuntimePreference) {
    return null
  }
  const preference = newWindowsDriveProjectRuntimePreference({
    ...env,
    repo,
    globalWindowsRuntimeDefault: state.settings.localWindowsRuntimeDefault
  })
  // With no WSL host to offer (hosts off, blocked or unshipped), a new project keeps today's runtime.
  return preference && env.wslHostsTakeNewWork() ? { project, preference } : null
}

type NoticeUpdate = Pick<GlobalSettings, 'wslRuntimeRetiredNoticeRepoIds'>
/** A pin written after `addRepo` returned: save and broadcast `update`, and re-route `repoIds`. */
export type LaterDrivePin = (update: NoticeUpdate, repoIds: readonly string[]) => void

function pin(
  state: NewDriveState,
  repo: NewDriveRepo,
  env: NewDriveEnv
): { update: NoticeUpdate; repoIds: readonly string[] } | null {
  const plan = planNewWindowsDriveProjectDefault(state, repo, env)
  if (!plan) {
    return null
  }
  plan.project.localWindowsRuntimePreference = plan.preference
  const queued = state.settings.wslRuntimeRetiredNoticeRepoIds ?? []
  const update = {
    wslRuntimeRetiredNoticeRepoIds: queued.includes(repo.id) ? queued : [...queued, repo.id]
  }
  state.settings.wslRuntimeRetiredNoticeRepoIds = update.wslRuntimeRetiredNoticeRepoIds
  return { update, repoIds: [...plan.project.sourceRepoIds] }
}

/** A drive other than C: waits for a fresh lookup; an undecided one, or one mapped into WSL, is left alone. */
async function pinAfterDriveLookup(
  readState: () => NewDriveState,
  repo: NewDriveRepo,
  env: NewDriveEnv,
  lookUp: (letter: string) => Promise<DriveLookup>,
  onLaterPin: LaterDrivePin
): Promise<void> {
  const letter = driveLetterToLookUp(repo.path)
  const asWindows: NewDriveEnv = { ...env, driveLocality: () => 'windows' }
  // Asks Windows only when a Windows drive would be pinned at all. No `.git` is read before the
  // answer: the drive may be a distro's share, and this runs on the main thread.
  if (
    !letter ||
    env.driveLocality(repo.path) !== 'unknown' ||
    !planNewWindowsDriveProjectDefault(readState(), repo, {
      ...asWindows,
      readWorktreeLinks: () => []
    })
  ) {
    return
  }
  // Re-planned on the state after the lookup: a removal or a choice made meanwhile is never written over.
  const pinIfWindows = (lookup: DriveLookup): void => {
    const pinned = lookup.locality === 'windows' ? pin(readState(), repo, asWindows) : null
    if (pinned) {
      onLaterPin(pinned.update, pinned.repoIds)
    }
  }
  const first = await lookUp(letter)
  pinIfWindows(first)
  if (first.locality === 'unknown' && first.retryInMs !== null) {
    // Once, when the classifier's backoff ends; the add has long returned, so nothing waits on it.
    setTimeout(() => {
      lookUp(letter).then(pinIfWindows, (error: unknown) =>
        console.warn('[wsl] Could not check a new project’s drive again:', error)
      )
    }, first.retryInMs).unref?.()
  }
}

/**
 * Sets the default on the project `addRepo` just made for `repo` and queues its notice. `now` is
 * the settings change written at once (C:, known to be this computer's). Any other letter is
 * pinned through `onLaterPin` once a fresh, non-opening lookup says it is this computer's (an add
 * is the user's act); `settled` resolves after that first lookup, so the add can wait for it.
 */
export function applyNewWindowsDriveProjectDefault(
  readState: () => NewDriveState,
  repo: NewDriveRepo,
  onLaterPin: LaterDrivePin,
  env: NewDriveEnv = {
    platform: process.platform,
    readWorktreeLinks: readMainCheckoutWorktreeLinks,
    driveLocality: knownDriveLocality,
    wslHostsTakeNewWork: () => wslHostsTakeNewWork(readState().settings)
  },
  lookUp: (letter: string) => Promise<DriveLookup> = freshDriveLocality
): { now: NoticeUpdate | null; settled: Promise<void> } {
  const now = pin(readState(), repo, env)?.update ?? null
  return {
    now,
    settled: now ? Promise.resolve() : pinAfterDriveLookup(readState, repo, env, lookUp, onLaterPin)
  }
}

/** The renderer's `selectWslHostsTakeNewWork`, as main reads it: on, not blocked, server files shipped. */
export function wslHostsTakeNewWork(
  settings: Pick<GlobalSettings, 'experimentalWslHosts'>
): boolean {
  return wslHostsOptedIn(settings) && getWslHostService()?.hasServerFiles() === true
}

/** Drops `repoIds` from the queued notices; null when none was queued. Read and written in one turn, so a
 * repo queued meanwhile is never lost. */
export function withoutWslRuntimeRetiredNotices(
  settings: Pick<GlobalSettings, 'wslRuntimeRetiredNoticeRepoIds'>,
  repoIds: readonly string[]
): Pick<GlobalSettings, 'wslRuntimeRetiredNoticeRepoIds'> | null {
  const queued = settings.wslRuntimeRetiredNoticeRepoIds ?? []
  const kept = queued.filter((id) => !repoIds.includes(id))
  return kept.length === queued.length ? null : { wslRuntimeRetiredNoticeRepoIds: kept }
}

/** Only a main checkout's `.git` folder; a linked worktree or submodule reads as unknown. */
export function readMainCheckoutWorktreeLinks(repoPath: string): string[] | null {
  try {
    const gitDir = join(repoPath, '.git')
    if (!statSync(gitDir).isDirectory()) {
      return null
    }
    const root = join(gitDir, 'worktrees')
    let names: string[]
    try {
      names = readdirSync(root)
    } catch {
      return []
    }
    return names.flatMap((name) => {
      try {
        return [readFileSync(join(root, name, 'gitdir'), 'utf8').trim()]
      } catch {
        return []
      }
    })
  } catch {
    return null
  }
}
