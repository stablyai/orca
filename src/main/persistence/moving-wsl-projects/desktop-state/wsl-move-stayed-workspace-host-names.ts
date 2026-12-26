/** What a workspace that stayed is called on its host: its paths there, and the name the user gave it. */
import type { Store } from '../../loading-store/store'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { toWindowsWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import { worktreeDisplayName } from '../../../workspaces/catalog/worktree-metadata-merge'
import type { OrcadMigrationPathRewriter } from '../../migrating-orcad-catalog/path-rewrite/orcad-migration-path-rewrite'
import { createUncToLinuxPathRewriter } from '../manifest-scope/wsl-move-path-rewriter'

const DRIVE_LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']

export function stayedPathRewriter({
  manifest,
  mappedDrives
}: Readonly<WslMoveCutover>): OrcadMigrationPathRewriter {
  const { distro } = manifest.source
  return createUncToLinuxPathRewriter(distro, [
    ...(mappedDrives ?? []),
    ...DRIVE_LETTERS.map((letter) => ({
      letter,
      share: toWindowsWslUncPath(`/mnt/${letter.toLowerCase()}`, distro)
    }))
  ])
}

/** The name the user gave it here; null when it only ever showed its branch. */
export function chosenName(
  profile: Pick<Store, 'getWorktreeMetaForHost'>,
  localIds: readonly string[],
  branch: string
): string | null {
  for (const localId of localIds) {
    const meta = profile.getWorktreeMetaForHost(localId, LOCAL_EXECUTION_HOST_ID)
    const shown = worktreeDisplayName(meta, branch.replace(/^refs\/heads\//, ''), '')
    if (shown.displayNameMode === 'fixed' && shown.displayName.trim()) {
      return shown.displayName.trim()
    }
  }
  return null
}
