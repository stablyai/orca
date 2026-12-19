// Main pins a new Windows-drive project to Windows when the global default is WSL and queues its
// repo id (wsl-drive-project-new-default.ts), whichever path added it. This tells the user once
// and offers the WSL host folder when the default's distro has a WSL host taking new work.
// Nothing runs until the user clicks.
import { toast } from 'sonner'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { isWslHostRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { windowsDrivePathToLinux } from '../../../../shared/file-access/wsl-paths'
import type { AddWslHostWindowsDriveFolderDeps } from '@/lib/workspace/creation/wsl-host-windows-drive-folder'
import {
  addWslHostWindowsDriveFolder,
  wslHostWindowsDriveFolderChoiceLabel
} from '@/lib/workspace/creation/wsl-host-windows-drive-folder'
import { wslRuntimeRetiredHint } from '../settings/general/project-runtime/wsl-runtime-retired-choices'
import { translate } from '@/i18n/i18n'

type HostEnvironment = Pick<PublicKnownRuntimeEnvironment, 'id' | 'orcadDeployment'>

/** The WSL host for `distro`, only while hosts take new work: main refuses the add otherwise. */
export function wslRuntimeRetiredNoticeHost(
  environments: readonly HostEnvironment[],
  distro: string | null,
  hostsTakeNewWork: boolean
): { id: string; distro: string } | null {
  if (!distro || !hostsTakeNewWork) {
    return null
  }
  const host = environments.find(
    (environment) =>
      isWslHostRuntimeEnvironment(environment) &&
      environment.orcadDeployment.distro.toLowerCase() === distro.toLowerCase()
  )
  return host && isWslHostRuntimeEnvironment(host)
    ? { id: host.id, distro: host.orcadDeployment.distro }
    : null
}

export function showWslRuntimeRetiredNotice(args: {
  repo: Pick<Repo, 'path' | 'displayName'>
  host: { id: string; distro: string } | null
  deps: AddWslHostWindowsDriveFolderDeps
}): void {
  const { repo, host } = args
  // Named, so notices queued together (a CLI batch, a relaunch) say which folder each offer adds.
  const title = translate('wslRuntimeRetired.addedTitle', '{{name}} runs on Windows', {
    name: repo.displayName
  })
  const linuxPath = windowsDrivePathToLinux(repo.path)
  if (!host || !linuxPath) {
    toast.info(title, { description: wslRuntimeRetiredHint() })
    return
  }
  toast.info(title, {
    // Describes the pin that just happened; the action's own trade-offs show where it is chosen.
    description: translate(
      'wslRuntimeRetired.pinnedBody',
      "Quibo doesn't run projects stored on Windows drives in WSL anymore, so this project's Git, terminals and agents run on Windows. To run agents in {{distro}} too, add the folder to {{distro}} as well.",
      { distro: host.distro }
    ),
    duration: Number.POSITIVE_INFINITY,
    action: {
      label: wslHostWindowsDriveFolderChoiceLabel(repo.path, host.distro),
      onClick: () => {
        // The click is the user's act, so this add may wake the distro.
        void addWslHostWindowsDriveFolder(
          {
            environmentId: host.id,
            distro: host.distro,
            linuxPath,
            displayName: repo.displayName
          },
          args.deps
        )
      }
    }
  })
}
