// The card's third choice: keep the repo on the Windows drive and add it on the distro's WSL host
// as an agents-only folder (/mnt/<letter>/…). The Windows entry keeps Git; nothing is picked for the user.
import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { windowsDrivePathToLinux } from '../../../../shared/file-access/wsl-paths'
import {
  addWslHostWindowsDriveFolder,
  showWslHostWindowsDriveFolderUpdateRequired,
  wslHostServesWindowsDriveFolders,
  wslHostWindowsDriveFolderChoiceLabel,
  wslHostWindowsDriveFolderWarning
} from '@/lib/workspace/creation/wsl-host-windows-drive-folder'

const WINDOWS_DRIVE = /^([A-Za-z]:)[\\/]/

/** The project's first local Windows-drive repo, as the WSL host mounts it; null when it has none.
 * A project with several drive repos gets this one here; Add Project adds the others the same way. */
function useHostFolderTarget(
  projectId: string,
  hostId: ExecutionHostId
): { linuxPath: string; drive: string; added: boolean } | null {
  const windowsPath = useAppStoreFields(['projects', 'repos'], (s) => {
    const repoIds = s.projects.find((project) => project.id === projectId)?.sourceRepoIds ?? []
    return (
      s.repos.find(
        (entry) =>
          repoIds.includes(entry.id) &&
          getRepoExecutionHostId(entry) === LOCAL_EXECUTION_HOST_ID &&
          WINDOWS_DRIVE.test(entry.path)
      )?.path ?? null
    )
  })
  const linuxPath = windowsPath ? windowsDrivePathToLinux(windowsPath) : null
  const added = useAppStoreKey(
    'repos',
    (repos) =>
      linuxPath !== null &&
      repos.some((entry) => getRepoExecutionHostId(entry) === hostId && entry.path === linuxPath)
  )
  const drive = windowsPath ? WINDOWS_DRIVE.exec(windowsPath)?.[1] : undefined
  return linuxPath && drive ? { linuxPath, drive, added } : null
}

export function WslDriveHostFolderChoice({
  projectId,
  name,
  distro,
  hostId,
  onAdded
}: {
  projectId: string
  name: string
  distro: string
  hostId: ExecutionHostId
  /** The folder is on the host; the card goes on to convert the C:\ entry, never silently. */
  onAdded: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const [step, setStep] = useState<'closed' | 'confirm' | 'adding'>('closed')
  const target = useHostFolderTarget(projectId, hostId)
  const parsed = parseExecutionHostId(hostId)
  if (!target || target.added || parsed?.kind !== 'runtime') {
    return null
  }
  const environmentId = parsed.environmentId
  const label = wslHostWindowsDriveFolderChoiceLabel(target.drive, distro, t)
  const add = async (): Promise<void> => {
    setStep('adding')
    // A click is the user's act, so the add may wake the distro; nothing here runs on its own.
    const repo = await addWslHostWindowsDriveFolder(
      { environmentId, distro, linuxPath: target.linuxPath, displayName: name },
      {
        servesWindowsDriveFolders: wslHostServesWindowsDriveFolders,
        addRepoPath: (path, kind, options) =>
          useAppStore.getState().addRepoPath(path, kind, options),
        onUpdateRequired: showWslHostWindowsDriveFolderUpdateRequired
      }
    )
    setStep(repo ? 'closed' : 'confirm')
    if (repo) {
      onAdded()
    }
  }
  if (step === 'closed') {
    return (
      <Button type="button" size="xs" variant="outline" onClick={() => setStep('confirm')}>
        {label}
      </Button>
    )
  }
  return (
    <div className="basis-full space-y-1.5" data-testid="wsl-drive-host-folder-confirm">
      <p className="text-muted-foreground">{wslHostWindowsDriveFolderWarning(t)}</p>
      <div className="flex flex-wrap gap-1.5">
        <Button type="button" size="xs" disabled={step === 'adding'} onClick={() => void add()}>
          {label}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={step === 'adding'}
          onClick={() => setStep('closed')}
        >
          {t('wslDriveProject.cancel', 'Cancel')}
        </Button>
      </div>
    </div>
  )
}
