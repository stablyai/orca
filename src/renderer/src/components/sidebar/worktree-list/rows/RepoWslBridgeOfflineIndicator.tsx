import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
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
      why={t(
        'wslMove.offline.why',
        'Orca no longer opens WSL projects from Windows. Move this project to the {{distro}} host to keep using it, or remove it from Orca. Your files stay where they are.',
        { distro }
      )}
      turnOnWhy={t(
        'wslMove.offline.turnOnWhy',
        'Orca no longer opens WSL projects from Windows. Turn on WSL hosts, then move this project to the {{distro}} host to keep using it, or remove it from Orca. Your files stay where they are.',
        { distro }
      )}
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
