// An agents-only folder project on a WSL host's Windows drive (/mnt/<letter>/…): Orca runs no Git
// there, so the Windows entry keeps Source Control, worktrees and branches.
import { toast } from 'sonner'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { AddRepoPathOptions } from '@/store/repos/repo-state'
import { WSL_HOST_WINDOWS_DRIVE_FOLDER_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

/** True or false from the host's last verified status; null while it never answered (a stopped distro stays stopped). */
export function wslHostServesWindowsDriveFolders(environmentId: string): boolean | null {
  const entry = readRuntimeHostStatusEntry(environmentId)
  const capabilities = isRuntimeHostContactRevoked(entry)
    ? undefined
    : lastVerifiedRuntimeStatus(entry)?.capabilities
  return capabilities
    ? capabilities.includes(WSL_HOST_WINDOWS_DRIVE_FOLDER_RUNTIME_CAPABILITY)
    : null
}

export type AddWslHostWindowsDriveFolderDeps = {
  servesWindowsDriveFolders: (environmentId: string) => boolean | null
  addRepoPath: (path: string, kind: 'folder', options: AddRepoPathOptions) => Promise<Repo | null>
  onUpdateRequired: (distro: string) => void
}

/**
 * Adds `linuxPath` on the WSL host as an agents-only folder. A host known to lack the capability is
 * never asked; an older host that was not yet seen drops the flag and refuses the drive as before.
 */
export async function addWslHostWindowsDriveFolder(
  args: {
    environmentId: string
    distro: string
    linuxPath: string
    displayName?: string
    onWindowsDriveRefusal?: AddRepoPathOptions['onWindowsDriveRefusal']
  },
  deps: AddWslHostWindowsDriveFolderDeps
): Promise<Repo | null> {
  if (deps.servesWindowsDriveFolders(args.environmentId) === false) {
    deps.onUpdateRequired(args.distro)
    return null
  }
  return deps.addRepoPath(args.linuxPath, 'folder', {
    runtimeEnvironmentId: args.environmentId,
    allowWindowsDrive: true,
    ...(args.displayName ? { displayName: args.displayName } : {}),
    ...(args.onWindowsDriveRefusal ? { onWindowsDriveRefusal: args.onWindowsDriveRefusal } : {})
  })
}

export function wslHostWindowsDriveFolderUpdateCopy(
  distro: string,
  t: Translate = translate
): string {
  return t(
    'wslHostWindowsDriveFolder.updateHost',
    'Update Quibo in {{distro}} to run agents on a Windows-drive folder there.',
    { distro }
  )
}

export function showWslHostWindowsDriveFolderUpdateRequired(distro: string): void {
  toast.error(wslHostWindowsDriveFolderUpdateCopy(distro))
}

/** One label wherever the choice is offered; `drive` is a Windows path whose letter names the drive. */
export function wslHostWindowsDriveFolderChoiceLabel(
  windowsPath: string,
  distro: string,
  t: Translate = translate
): string {
  const letter = /^([A-Za-z]):/.exec(windowsPath)?.[1]?.toUpperCase() ?? 'C'
  return t('wslHostWindowsDriveFolder.choice', 'Keep on {{drive}}, run agents in {{distro}}', {
    drive: `${letter}:\\`,
    distro
  })
}

/** What the user gives up, shown before they choose: the copy is the contract for this mode. */
export function wslHostWindowsDriveFolderWarning(t: Translate = translate): string {
  return t(
    'wslHostWindowsDriveFolder.warning',
    'For agents and terminals only. Source Control, worktrees and branches stay in the Windows entry. Edits made from Windows appear on refresh. Search and Quick Open can be slow or time out on large folders. Git that agents run there themselves can report false line-ending changes and be slow.'
  )
}
