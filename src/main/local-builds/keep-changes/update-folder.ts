import { dialog } from 'electron'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import type { KeepChangesStatus } from '#shared/updater/keep-changes-update'
import { translateMain } from '../../i18n/main-i18n'
import { orcaUserDir } from '../../credentials/orca-user-directory'
import { git, pathExists } from './git-commands'
import { removeApp } from './switch-app'
import type { Job } from './update-state'

export const updatesFolder = (): string => join(orcaUserDir(), 'updates')

export const packagedAppPath = ({ folder }: Job): string => join(folder, 'dist/mac-arm64/Orca.app')

/** New names for every attempt, so one that was cut off can never block the next. */
export function createJob(version: string, app: string, checkout: string): Job {
  const stamp = Date.now().toString(36)
  return {
    version,
    app,
    checkout,
    withoutUncommitted: false,
    folder: join(updatesFolder(), `orca-${version}-${stamp}`),
    branch: `orca-update/v${version}-${stamp}`,
    commits: null,
    official: [],
    applied: 0,
    alreadyOfficial: []
  }
}

/** Its own branch and folder: the user's checkout and branches are never written to. */
export async function createUpdateFolder(
  { checkout, folder, branch }: Job,
  release: string,
  signal: AbortSignal
): Promise<void> {
  await mkdir(updatesFolder(), { recursive: true })
  await git(checkout, ['worktree', 'add', '-B', branch, folder, release], signal)
}

export async function discardUpdateFolder(
  { checkout, folder, branch, commits }: Job,
  pidPath: string
): Promise<void> {
  // An interrupted package may still be writing to this worktree.
  if (await pathExists(pidPath)) {
    return
  }
  if (!commits) {
    // Cut off while it was created, so nobody has worked in it. Git keeps such a folder locked.
    await removeApp(folder)
    await git(checkout, ['worktree', 'remove', '-f', '-f', folder]).catch(() => undefined)
    await git(checkout, ['branch', '-D', branch]).catch(() => undefined)
    return
  }
  // The branch stays, and Git refuses to remove a folder that holds uncommitted work.
  if (await pathExists(folder)) {
    await git(checkout, ['worktree', 'remove', folder]).catch((error: unknown) =>
      console.warn('[keep-changes] Kept an update folder:', errorMessage(error))
    )
  }
}

export function readyStatus({ version, commits, alreadyOfficial }: Job): KeepChangesStatus {
  const skipped = [...alreadyOfficial]
  const changes = (commits ?? []).flatMap(({ subject }) => {
    const index = skipped.indexOf(subject)
    if (index === -1) {
      return [subject]
    }
    skipped.splice(index, 1)
    return []
  })
  return {
    phase: 'ready',
    version,
    changes,
    alreadyOfficial
  }
}

export async function pickSourceFolder(): Promise<string | undefined> {
  const picked = await dialog.showOpenDialog({
    title: translateMain('updates.keepChanges.chooseSource', 'Choose the Orca source folder'),
    properties: ['openDirectory']
  })
  return picked.canceled ? undefined : picked.filePaths[0]
}
