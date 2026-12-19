import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { wslSetVersion2Command } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import { WslBridgeOfflineIndicator } from '@/components/wsl-move/WslBridgeOfflineIndicator'

/** A repo header's offline bridge state: Move preselects this repo, Remove removes it from Orca. */
export function RepoWslBridgeOfflineIndicator({
  repo,
  distro
}: {
  repo: Repo
  distro: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <WslBridgeOfflineIndicator
      distro={distro}
      why={(step) =>
        step === 'convert'
          ? t(
              'wslMove.offline.wsl1',
              '{{distro}} uses WSL 1, which can’t run a Quibo host. Convert it with {{command}}, then move this project to its host, or remove it from Quibo.',
              { distro, command: wslSetVersion2Command(distro) }
            )
          : step === 'turn-on'
            ? t(
                'wslMove.offline.turnOnWhy',
                'Quibo no longer opens WSL projects from Windows. Turn on WSL hosts, then move this project to the {{distro}} host to keep using it, or remove it from Quibo. Your files stay where they are.',
                { distro }
              )
            : step === 'none'
              ? t(
                  'wslMove.offline.pausedWhy',
                  'Quibo no longer opens WSL projects from Windows, and moves to WSL hosts are paused for now. You can remove this project from Quibo. Your files stay where they are.'
                )
              : t(
                  'wslMove.offline.why',
                  'Quibo no longer opens WSL projects from Windows. Move this project to the {{distro}} host to keep using it, or remove it from Quibo. Your files stay where they are.',
                  { distro }
                )
      }
      only={() => ({ kind: 'repo', id: repo.id })}
      onRemove={() =>
        useAppStore.getState().openModal('confirm-remove-folder', {
          repoId: repo.id,
          displayName: repo.displayName,
          hostId: getRepoExecutionHostId(repo)
        })
      }
    />
  )
}
