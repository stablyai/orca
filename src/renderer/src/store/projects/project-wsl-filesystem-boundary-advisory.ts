import { toast } from 'sonner'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { Project } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import {
  getWslFilesystemBoundaryDistro,
  wslHostMovableDistroOfPath
} from '../../../../shared/file-access/wsl-paths'
import { wslMappedDrivePathToShare } from '../../../../shared/wsl-move/wsl-mapped-drive-share-path'
import { resolveProjectExecutionRuntime } from '../../../../shared/execution-host/project-execution-runtime'
import { translate } from '@/i18n/i18n'
import { joinSentences } from '../../../../shared/text/sentence-joining'

type BoundaryAdvisorySettings = Pick<GlobalSettings, 'localWindowsRuntimeDefault'>

/** The distro this project's git runs in, or null when it runs on the Windows host or elsewhere. */
function getProjectWslRuntimeDistro(
  repo: Repo,
  projects: readonly Project[],
  settings: BoundaryAdvisorySettings
): string | null {
  const project = projects.find((candidate) => candidate.sourceRepoIds.includes(repo.id))
  const resolution = resolveProjectExecutionRuntime({
    // Non-Windows hosts cannot produce drive/WSL UNC repo paths; boundary detection rejects them even with win32 here.
    appPlatform: 'win32',
    projectId: project?.id ?? repo.id,
    projectRuntimePreference: project?.localWindowsRuntimePreference,
    globalWindowsRuntimeDefault: settings.localWindowsRuntimeDefault
  })
  // Unusable runtimes already need repair; avoid stacking a performance advisory on that prompt.
  // A project pinned to Git for Windows keeps only its terminals and agents in WSL.
  return resolution.status === 'resolved' &&
    resolution.runtime.kind === 'wsl' &&
    resolution.runtime.git !== 'windows-host'
    ? resolution.runtime.distro
    : null
}

/** What the advisory reads about a drive mapped into a distro; the defaults load lazily, past the store. */
export type MappedDriveAdvisoryDeps = {
  /** The share a drive letter maps to in main's settled answers (no new lookup); null if local or unknown. */
  driveShare: (letter: string) => Promise<string | null>
  /** The existing move onto `distro`'s host for `repo`; null where no host takes it. */
  moveToHost: (repo: Repo, distro: string) => { distro: string; open: () => void } | null
}

// Lazy: the move entry reads the store, which loads this module.
async function defaultMappedDriveDeps(): Promise<MappedDriveAdvisoryDeps> {
  const move = await import('../../components/wsl-move/wsl-mapped-drive-advisory-move')
  return { driveShare: move.classifiedDriveShare, moveToHost: move.moveToWslHostAction }
}

/** A drive letter other than C:, the only kind that can be mapped to a share. */
function mappableDriveLetter(path: string): string | null {
  const letter = /^([A-Za-z]):[\\/]/.exec(path)?.[1]?.toUpperCase()
  return letter && letter !== 'C' ? letter : null
}

/** The distro whose own filesystem a drive-letter path is, by its letter's classified share; else null. */
async function mappedDriveDistroOf(
  path: string,
  letter: string,
  deps: MappedDriveAdvisoryDeps
): Promise<string | null> {
  const share = await deps.driveShare(letter)
  const sharePath = share ? wslMappedDrivePathToShare(path, { letter, share }) : null
  // A share of a distro's own `/mnt/<x>` is a Windows drive again; the usual advisory fits it.
  return sharePath ? wslHostMovableDistroOfPath(sharePath) : null
}

function warnMappedDriveBoundary(
  repo: Repo,
  mapped: { letter: string; distro: string },
  gitDistro: string,
  deps: MappedDriveAdvisoryDeps
): void {
  const move = deps.moveToHost(repo, mapped.distro)
  const description = translate(
    'auto.store.slices.repos.wslMappedDriveBoundaryDescription',
    '{{drive}} maps to {{distro}} over a network share. Git for this project runs in {{gitDistro}} through /mnt/{{letter}}, which is slow, and fails if that drive is not mounted there.',
    {
      drive: `${mapped.letter}:`,
      distro: mapped.distro,
      gitDistro,
      letter: mapped.letter.toLowerCase()
    }
  )
  toast.warning(
    translate(
      'auto.store.slices.repos.wslMappedDriveBoundaryTitle',
      "{{name}} is {{distro}}'s own files, opened through a drive letter",
      { name: repo.displayName, distro: mapped.distro }
    ),
    {
      // One toast per project: stacked adds each keep their own, so a click moves the one it names.
      id: `wsl-mapped-drive-boundary:${repo.id}`,
      description: move
        ? description
        : joinSentences([
            description,
            translate(
              'auto.store.slices.repos.wslMappedDriveBoundaryNoHost',
              'Add it from \\\\wsl.localhost\\{{distro}} instead to run Git on its own path.',
              { distro: mapped.distro }
            )
          ]),
      ...(move
        ? {
            duration: Number.POSITIVE_INFINITY,
            action: {
              label: translate('wslMove.entry.projectMenu', 'Move to {{distro}} host…', {
                distro: move.distro
              }),
              // The user's choice: nothing moves until the dialog's Move.
              onClick: move.open
            }
          }
        : {})
    }
  )
}

/** True when the mapped-drive advisory was shown; any failure on its way falls back to the usual one. */
async function warnedForMappedDrive(
  repo: Repo,
  gitDistro: string,
  injected: MappedDriveAdvisoryDeps | undefined
): Promise<boolean> {
  const letter = mappableDriveLetter(repo.path)
  if (!letter) {
    return false
  }
  try {
    const deps = injected ?? (await defaultMappedDriveDeps())
    const mappedDistro = await mappedDriveDistroOf(repo.path, letter, deps)
    if (!mappedDistro) {
      return false
    }
    warnMappedDriveBoundary(repo, { letter, distro: mappedDistro }, gitDistro, deps)
    return true
  } catch (error) {
    console.warn('Could not check whether a new project’s drive maps into WSL:', error)
    return false
  }
}

/** Warn when project tree stays on Windows drive while git runs in WSL, paying 9p/drvfs per command. Worktree placement fixes new workspaces, not the original tree. */
export async function warnIfProjectCrossesWslFilesystemBoundary(
  repo: Repo,
  readProjects: () => Promise<readonly Project[]>,
  settings: BoundaryAdvisorySettings | null,
  mappedDriveDeps?: MappedDriveAdvisoryDeps
): Promise<void> {
  try {
    if (!settings || getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
      return
    }
    // Main's catalog, not the renderer's copy: adding the repo may have just pinned its Git.
    const projects = await readProjects()
    const distro = getWslFilesystemBoundaryDistro({
      projectPath: repo.path,
      wslRuntimeDistro: getProjectWslRuntimeDistro(repo, projects, settings)
    })
    if (!distro) {
      return
    }
    // A letter classified as a distro's share is that distro's files, not a Windows drive. A letter
    // not yet classified (cold), unnamed or local keeps the usual advisory, never a guess. Only
    // main's settled answers are read: no new lookup, no drive opened, no distro booted.
    if (await warnedForMappedDrive(repo, distro, mappedDriveDeps)) {
      return
    }
    toast.warning(
      translate(
        'auto.store.slices.repos.wslFilesystemBoundaryTitle',
        'This project is stored on a Windows drive'
      ),
      {
        description: translate(
          'auto.store.slices.repos.wslFilesystemBoundaryDescription',
          'Git for this project runs in {{distro}}, which reaches Windows drives over the WSL filesystem bridge. Expect git to be roughly 20x slower than it would be on a copy stored inside {{distro}}.',
          { distro }
        )
      }
    )
  } catch (err) {
    // Why: adding a project should not fail because a performance advisory could not be computed.
    console.warn('Failed to check WSL filesystem boundary for added project:', err)
  }
}
