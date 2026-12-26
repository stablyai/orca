import type { ReactNode } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { WslUncPathSubject } from '../../../../shared/file-access/wsl-paths'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { wslSetVersion2Command } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WslMoveRowRef } from '../../../../shared/wsl-move/wsl-move-driver-types'
import { useWslBridgeOfflineSubject } from './use-wsl-bridge-offline-distro'
import { useWslMoveRefusesRepo } from './use-wsl-move-refuses-repo'
import {
  wslBridgeOfflineDrivePath,
  wslBridgeOfflineProjectRepoIds,
  type WslBridgeOfflineNextStep
} from './wsl-bridge-offline'

/** An offline project as the marks, the strip and the workspace menu show it. */
export type WslBridgeOfflineProject = {
  distro: string
  /** Its own wording for a step. */
  why: (step: WslBridgeOfflineNextStep) => string
  /** The rows a move preselects. */
  only: () => WslMoveRowRef | readonly WslMoveRowRef[]
  /** The move would refuse it as it is. */
  cannotMove?: boolean
  /** A Windows drive seen through WSL; `drivePath` null when it has none Orca can open. */
  drive?: { drivePath: string | null; onConvert: () => void } | null
  onRemove: () => void
}

export function useRepoWslBridgeOffline(
  repo: Repo,
  { distro, drive }: WslUncPathSubject
): WslBridgeOfflineProject {
  const t = useTranslate()
  const cannotMove = useWslMoveRefusesRepo(drive ? null : repo, distro)
  const drivePath = drive ? wslBridgeOfflineDrivePath(repo.path) : null
  const onRemove = (): void =>
    appStoreActions.openModal('confirm-remove-folder', {
      repoId: repo.id,
      displayName: repo.displayName,
      hostId: getRepoExecutionHostId(repo)
    })
  return {
    distro,
    cannotMove,
    drive: drive
      ? {
          drivePath,
          onConvert: () =>
            appStoreActions.openModal('wsl-drive-unc-convert', {
              distro,
              drivePath,
              repoIds: wslBridgeOfflineProjectRepoIds(useAppStore.getState(), [repo.id]),
              onRemove
            })
        }
      : null,
    why: (step) => projectWhy(step, { distro, drive, drivePath, cannotMove }, t),
    only: () => ({ kind: 'repo', id: repo.id }),
    onRemove
  }
}

function useFolderWorkspaceWslBridgeOffline(
  folder: FolderWorkspace,
  { distro, drive }: WslUncPathSubject
): WslBridgeOfflineProject {
  const t = useTranslate()
  const drivePath = drive ? wslBridgeOfflineDrivePath(folder.folderPath) : null
  const onRemove = (): void =>
    appStoreActions.openModal('confirm-remove-folder', {
      folderWorkspaceId: folder.id,
      displayName: folder.name,
      hostId: LOCAL_EXECUTION_HOST_ID
    })
  return {
    distro,
    drive: drive
      ? {
          drivePath,
          onConvert: () =>
            appStoreActions.openModal('wsl-drive-unc-convert', {
              distro,
              drivePath,
              repoIds: [],
              folderWorkspaceIds: [folder.id],
              onRemove
            })
        }
      : null,
    why: (step) => projectWhy(step, { distro, drive, drivePath }, t),
    only: () => ({ kind: 'folder', id: folder.id }),
    onRemove
  }
}

type RenderOfflineProject = (project: WslBridgeOfflineProject) => ReactNode

function OfflineRepo({
  repo,
  subject,
  children
}: {
  repo: Repo
  subject: WslUncPathSubject
  children: RenderOfflineProject
}): ReactNode {
  return children(useRepoWslBridgeOffline(repo, subject))
}

/** Renders `children` for a repo of this computer whose own folder is offline, else `fallback`. */
export function OfflineWslRepo({
  repo,
  children,
  fallback = null
}: {
  repo: Repo
  children: RenderOfflineProject
  fallback?: ReactNode
}): ReactNode {
  const subject = useWslBridgeOfflineSubject(repo)
  return subject ? (
    <OfflineRepo repo={repo} subject={subject}>
      {children}
    </OfflineRepo>
  ) : (
    fallback
  )
}

function OfflineFolder({
  folder,
  subject,
  children
}: {
  folder: FolderWorkspace
  subject: WslUncPathSubject
  children: RenderOfflineProject
}): ReactNode {
  return children(useFolderWorkspaceWslBridgeOffline(folder, subject))
}

/** The same for a folder workspace of this computer. */
export function OfflineWslFolderWorkspace({
  folder,
  children,
  fallback = null
}: {
  folder: FolderWorkspace
  children: RenderOfflineProject
  fallback?: ReactNode
}): ReactNode {
  const subject = useWslBridgeOfflineSubject({
    path: folder.folderPath,
    executionHostId: LOCAL_EXECUTION_HOST_ID
  })
  return subject ? (
    <OfflineFolder folder={folder} subject={subject}>
      {children}
    </OfflineFolder>
  ) : (
    fallback
  )
}

function projectWhy(
  step: WslBridgeOfflineNextStep,
  {
    distro,
    drive,
    drivePath,
    cannotMove
  }: { distro: string; drive: boolean; drivePath: string | null; cannotMove?: boolean },
  t: Translate
): string {
  return step === 'drivePath'
    ? t(
        'wslMove.offline.driveWhy',
        'Orca no longer opens Windows-drive projects through WSL. Open this project at {{drivePath}} to keep using it, or remove it from Orca. Your files stay where they are.',
        { drivePath: drivePath ?? '' }
      )
    : step === 'noDrivePath'
      ? t(
          'wslMove.offline.driveNoPathWhy',
          'Orca no longer opens Windows-drive projects through WSL, and this one has no Windows drive path Orca can open. You can remove it from Orca. Your files stay where they are.'
        )
      : drive && step === 'none'
        ? t(
            'wslMove.offline.drivePausedWhy',
            'Orca no longer opens Windows-drive projects through WSL, and opening them at their drive path is paused for now. You can remove this project from Orca. Your files stay where they are.'
          )
        : step === 'convert'
          ? cannotMove
            ? t(
                'wslMove.offline.wsl1CannotMove',
                '{{distro}} uses WSL 1, which can’t run an Orca host. Convert it with {{command}}, then open this menu again to see how to use this project on its host, or remove it from Orca.',
                { distro, command: wslSetVersion2Command(distro) }
              )
            : t(
                'wslMove.offline.wsl1',
                '{{distro}} uses WSL 1, which can’t run an Orca host. Convert it with {{command}}, then move this project to its host, or remove it from Orca.',
                { distro, command: wslSetVersion2Command(distro) }
              )
          : step === 'restart'
            ? t(
                'wslMove.offline.restartWhy',
                'WSL hosts are off. Restart Orca to open this project from Windows again, or remove it from Orca. Your files stay where they are.'
              )
            : step === 'none'
              ? t(
                  'wslMove.offline.pausedWhy',
                  'Orca no longer opens WSL projects from Windows, and moves to WSL hosts are paused for now. You can remove this project from Orca. Your files stay where they are.'
                )
              : step === 'cannotMove'
                ? t(
                    'wslMove.offline.cannotMoveWhy',
                    'Orca no longer opens WSL projects from Windows, and this one can’t move to the {{distro}} host as it is. See why and what you can do, or remove it from Orca. Your files stay where they are.',
                    { distro }
                  )
                : t(
                    'wslMove.offline.why',
                    'Orca no longer opens WSL projects from Windows. Move this project to the {{distro}} host to keep using it, or remove it from Orca. Your files stay where they are.',
                    { distro }
                  )
}
