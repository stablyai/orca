// The card's third choice: keep the repo on the Windows drive and add it on the distro's WSL host
// as an agents-only folder (/mnt/<letter>/…). The Windows entry keeps Git; nothing is picked for the user.
import React, { useEffect, useRef, useState } from 'react'
import { Check, MonitorCog } from 'lucide-react'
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
import { SidebarNoticeCard } from '../sidebar/SidebarNoticeCard'
import { askSaveFailedToast, notNowWslDriveRuntimeAsk } from './wsl-drive-runtime-ask-actions'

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

export type WslDriveHostFolder = { environmentId: string; linuxPath: string; drive: string }

export function WslDriveHostFolderChoice({
  projectId,
  distro,
  hostId,
  disabled,
  onChoose
}: {
  projectId: string
  distro: string
  hostId: ExecutionHostId
  disabled: boolean
  onChoose: (folder: WslDriveHostFolder) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const target = useHostFolderTarget(projectId, hostId)
  const parsed = parseExecutionHostId(hostId)
  if (!target || target.added || parsed?.kind !== 'runtime') {
    return null
  }
  const { linuxPath, drive } = target
  const { environmentId } = parsed
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      disabled={disabled}
      onClick={() => onChoose({ environmentId, linuxPath, drive })}
    >
      {wslHostWindowsDriveFolderChoiceLabel(drive, distro, t)}
    </Button>
  )
}

/** Replaces the project's card while that choice is open: what it gives up, then that it was added. */
export function WslDriveHostFolderConfirm({
  projectId,
  name,
  distro,
  folder,
  onClose
}: {
  projectId: string
  name: string
  distro: string
  folder: WslDriveHostFolder
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [step, setStep] = useState<'confirm' | 'adding' | 'added'>('confirm')
  const cardRef = useRef<HTMLElement>(null)
  const added = step === 'added'
  useEffect(() => {
    // The pressed button is gone, so focus moves to the card, unless the user is elsewhere by now.
    if (document.activeElement === document.body) {
      cardRef.current?.focus()
    }
  }, [added])
  const add = async (): Promise<void> => {
    setStep('adding')
    // A click is the user's act, so the add may wake the distro; nothing here runs on its own.
    const repo = await addWslHostWindowsDriveFolder(
      {
        environmentId: folder.environmentId,
        distro,
        linuxPath: folder.linuxPath,
        displayName: name
      },
      {
        servesWindowsDriveFolders: wslHostServesWindowsDriveFolders,
        addRepoPath: (path, kind, options) =>
          useAppStore.getState().addRepoPath(path, kind, options),
        onUpdateRequired: showWslHostWindowsDriveFolderUpdateRequired
      }
    )
    setStep(repo ? 'added' : 'confirm')
    if (repo) {
      // Run on Windows was just turned down, so it waits as long as after "Not now".
      await notNowWslDriveRuntimeAsk(projectId).catch(askSaveFailedToast)
    }
  }
  if (added) {
    const title = t('wslHostWindowsDriveFolder.added', '{{name}} was added to {{distro}}', {
      name,
      distro
    })
    return (
      <SidebarNoticeCard
        ref={cardRef}
        icon={Check}
        label={title}
        testId="wsl-drive-host-folder-added"
      >
        <div role="status" className="space-y-1.5">
          <p className="font-semibold">{title}</p>
          <p className="text-muted-foreground">
            {t(
              'wslHostWindowsDriveFolder.addedNext',
              'Start agents and terminals from the new entry. The Windows entry keeps Source Control, worktrees and branches.'
            )}
          </p>
        </div>
        <Button type="button" size="xs" variant="outline" onClick={onClose}>
          {t('wslHostWindowsDriveFolder.done', 'Done')}
        </Button>
      </SidebarNoticeCard>
    )
  }
  const title = wslHostWindowsDriveFolderChoiceLabel(folder.drive, distro, t)
  const adding = step === 'adding'
  return (
    <SidebarNoticeCard
      ref={cardRef}
      icon={MonitorCog}
      label={title}
      testId="wsl-drive-host-folder-confirm"
    >
      <p className="font-semibold">{title}</p>
      <p className="text-muted-foreground">{wslHostWindowsDriveFolderWarning(t)}</p>
      <div className="flex flex-wrap gap-1.5">
        <Button type="button" size="xs" disabled={adding} onClick={() => void add()}>
          {t('wslHostWindowsDriveFolder.confirm', 'Confirm')}
        </Button>
        <Button type="button" size="xs" variant="ghost" disabled={adding} onClick={onClose}>
          {t('wslHostWindowsDriveFolder.back', 'Back')}
        </Button>
      </div>
    </SidebarNoticeCard>
  )
}
