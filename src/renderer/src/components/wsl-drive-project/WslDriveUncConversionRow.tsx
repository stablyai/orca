import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import type { Repo } from '../../../../shared/repository/repo-types'
import { parseWslUncPath, wslUncDrivePathToWindows } from '../../../../shared/file-access/wsl-paths'
import { SettingsRow } from '../settings/form-controls/SettingsFormControls'
import { useWslDriveUncConversion } from './use-wsl-drive-unc-conversion'
import { wslDriveUncWorktreeLinksMessage } from './wsl-drive-unc-conversion-copy'
import { useWslBridgeOfflineSubject } from '../wsl-move/use-wsl-bridge-offline-distro'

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
  const { step, setStep, convert, linkedWorktrees } = useWslDriveUncConversion(
    distro ? { distro, repoIds: [repo.id] } : null,
    drivePath,
    offline
  )
  if (!distro || !drivePath) {
    return null
  }
  return (
    <div className="space-y-2">
      <SettingsRow
        label={t('wslDriveUnc.label', 'Location')}
        alignTop
        description={t(
          'wslDriveUnc.description',
          'Quibo opens this project through WSL. Open it at {{drivePath}} instead: Git runs on Windows, which is much faster here, and terminals and agents stay in {{distro}}.',
          { drivePath, distro }
        )}
        control={
          step.kind === 'review' ||
          step.kind === 'converting' ||
          step.kind === 'worktrees' ||
          (step.kind === 'problem' && !step.retry) ? null : (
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
                  'Quibo pauses this project’s terminals, restarts, and reopens it at {{drivePath}}. Tabs, terminals with their history, chats and settings come along.',
                  { drivePath }
                )
              : t(
                  'wslDriveUnc.review',
                  'Quibo pauses this project’s terminals, restarts, and reopens it at {{drivePath}}. Tabs, terminals with their history, chats and settings come along, and paused terminals pick up where they were.',
                  { drivePath }
                )}
          </p>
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
