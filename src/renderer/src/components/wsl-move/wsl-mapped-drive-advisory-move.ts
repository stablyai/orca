// What the add-time filesystem advisory needs for a project on a drive mapped into a distro: the
// letter's share as main last classified it (settled answers only: no new lookup, never opening
// the drive or booting the distro), and the existing move onto that distro's host, which runs Git
// on the distro's own path.
import { useAppStore } from '@/store'
import type { Repo } from '../../../../shared/repository/repo-types'
import { selectWslHostsTakeNewWork } from '../settings/general/project-runtime/use-wsl-runtime-retired'
import { openWslMoveDialogFor } from './wsl-move-entry'
import { findWslHostForDistro } from './wsl-move-scope-rows'

/**
 * The share `letter` maps to as main's drive classifier last answered; null when local, unnamed,
 * not yet classified or unavailable. Asks for settled answers only: no new classification.
 */
export async function classifiedDriveShare(letter: string): Promise<string | null> {
  const mappedDrives = window.api?.wslDriveProject?.mappedDrives
  if (typeof mappedDrives !== 'function') {
    return null
  }
  try {
    const answers = await mappedDrives([letter], { knownOnly: true })
    return answers.find((answer) => answer.letter.toUpperCase() === letter)?.share ?? null
  } catch {
    return null
  }
}

/**
 * Opens the move of `repo` onto `distro`'s host, the user's choice; null where no host takes it.
 * Same gate as the project menu's move: hosts on and taking new work, server files not missing.
 */
export function moveToWslHostAction(
  repo: Pick<Repo, 'id'>,
  distro: string
): { distro: string; open: () => void } | null {
  const state = useAppStore.getState()
  const host = selectWslHostsTakeNewWork(state)
    ? findWslHostForDistro(state.runtimeEnvironments, distro)
    : null
  return host
    ? {
        distro: host.distro,
        open: () => openWslMoveDialogFor(host.distro, { kind: 'repo', id: repo.id })
      }
    : null
}
