import React, { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { parseWslUncPath, wslUncDrivePathToWindows } from '../../../../shared/file-access/wsl-paths'
import { SettingsRow } from '../settings/form-controls/SettingsFormControls'
import { useWslDriveUncConversion } from './use-wsl-drive-unc-conversion'
import { wslDriveUncWorktreeLinksMessage } from './wsl-drive-unc-conversion-copy'
import { useWslBridgeOfflineSubject } from '../wsl-move/use-wsl-bridge-offline-distro'
import { wslBridgeOfflineProjectRepoIds } from '../wsl-move/wsl-bridge-offline'
import { useAppStoreKey } from '@/store/use-app-store-keys'

/**
 * A project Orca opens through WSL's view of a Windows drive (`\\wsl.localhost\<d>\mnt\c\x`): Git
 * there is ~300x slower than Git for Windows, so Orca offers to reopen it at its drive path, with
 * terminals and agents still in the distro. Converting restarts Orca.
 */
export function WslDriveUncConversionRow({
  repo
}: {
  repo: Pick<Repo, 'id' | 'path'>
}): React.JSX.Element | null {
  const t = useTranslate()
  const distro = parseWslUncPath(repo.path)?.distro
  const drivePath = distro ? wslUncDrivePathToWindows(repo.path, distro) : null
  // Offline, the refusal copy never suggests keeping the project on WSL.
  const offline = useWslBridgeOfflineSubject(repo) !== null
  const projects = useAppStoreKey('projects')
  const repos = useAppStoreKey('repos')
  const repoIds = useMemo(
    () => wslBridgeOfflineProjectRepoIds({ projects, repos }, [repo.id]),
    [projects, repos, repo.id]
  )
  const { step, setStep, convert, linkedWorktrees } = useWslDriveUncConversion(
    distro ? { distro, repoIds } : null,
    drivePath,
    offline
  )
  if (!distro || !drivePath) {
    return null
  }
  const siblingDrivePaths = repos.flatMap((other) =>
    other.id !== repo.id &&
    repoIds.includes(other.id) &&
    getRepoExecutionHostId(other) === LOCAL_EXECUTION_HOST_ID
      ? (wslUncDrivePathToWindows(other.path, distro) ?? [])
      : []
  )
  return (
    <div className="space-y-2">
      <SettingsRow
        label={t('wslDriveUnc.label', 'Location')}
        alignTop
        description={t(
          'wslDriveUnc.description',
          'Orca opens this project through WSL. Open it at {{drivePath}} instead: Git runs on Windows, which is much faster here, and terminals and agents stay in {{distro}}.',
          { drivePath, distro }
        )}
        control={
          step.kind === 'review' ||
          step.kind === 'converting' ||
          step.kind === 'worktrees' ? null : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setStep({ kind: 'review' })}
            >
              {t('wslDriveUnc.convert', 'Open at {{drivePath}}', { drivePath })}
            </Button>
          )
        }
      />
      {step.kind === 'problem' ? (
        <div role="alert" className="space-y-1 text-xs text-muted-foreground wrap-anywhere">
          {step.messages.map((message) => (
            <p key={message}>{message}</p>
          ))}
        </div>
      ) : null}
      {step.kind === 'review' || step.kind === 'converting' || step.kind === 'worktrees' ? (
        <div className="space-y-2">
          {linkedWorktrees ? (
            <p className="text-xs text-muted-foreground wrap-anywhere">
              {wslDriveUncWorktreeLinksMessage(linkedWorktrees, t)}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            {linkedWorktrees
              ? t(
                  'wslDriveUnc.reviewWorktreeLinks',
                  'Orca pauses this project’s terminals, restarts, and reopens it at {{drivePath}}. Tabs, terminals with their history, chats and settings come along.',
                  { drivePath }
                )
              : t(
                  'wslDriveUnc.review',
                  'Orca pauses this project’s terminals, restarts, and reopens it at {{drivePath}}. Tabs, terminals with their history, chats and settings come along, and paused terminals pick up where they were.',
                  { drivePath }
                )}
          </p>
          {siblingDrivePaths.length > 0 ? (
            <p className="text-xs text-muted-foreground wrap-anywhere">
              {t(
                'wslDriveUnc.reviewSiblings',
                'The project’s other repositories reopen at their Windows paths too: {{paths}}.',
                { paths: siblingDrivePaths.join(', ') }
              )}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={step.kind === 'converting'}
              onClick={() => setStep({ kind: 'idle' })}
            >
              {t('wslDriveUnc.cancel', 'Cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={step.kind === 'converting'}
              onClick={() => void convert()}
            >
              {t('wslDriveUnc.confirm', 'Restart and convert')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
