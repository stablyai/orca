import React from 'react'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getActiveSidebarWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import type { WslMoveResult } from '../../../../shared/wsl-move/wsl-move-driver-types'
import type { LazyChunkRecoveryReloadOutcome } from '@/app-shell/startup/lazy-chunk-recovery-reload'
import { wslMoveBrowserLoginsNotCopied, wslMoveRefusalMessage } from './wsl-move-copy'
import { WslMoveBlockerList, type WslMoveBlockerView } from './WslMoveBlockerList'

export type WslMoveReloadState = 'idle' | 'reloading' | LazyChunkRecoveryReloadOutcome

export function wslMoveResultTitle(
  result: WslMoveResult,
  distro: string,
  t: Translate = translate
): string {
  switch (result.outcome) {
    case 'moved':
      return t('wslMove.result.movedTitle', 'Moved to the {{distro}} host', { distro })
    case 'reset':
      return t('wslMove.result.resetTitle', 'Nothing was moved')
    case 'waiting-for-host':
      return t('wslMove.result.waitingTitle', 'Waiting for the {{distro}} host', {
        distro
      })
    case 'refused':
      return result.code === 'wsl_move_finished_earlier_move'
        ? t('wslMove.result.earlierMoveTitle', 'An earlier move finished first')
        : t('wslMove.result.refusedTitle', 'Projects not moved')
  }
}

function reloadFailure(reload: WslMoveReloadState, t: Translate = translate): string | null {
  switch (reload) {
    case 'idle':
    case 'reloading':
      return null
    case 'checkpoint-refused':
      return t(
        'wslMove.result.reloadCheckpointRefused',
        'Orca could not back up unsaved files, so the window did not reload. Close this dialog, save or close those files, then use Reload now in the notice that stays open.'
      )
    case 'unload-vetoed':
      return t(
        'wslMove.result.reloadVetoed',
        'Something kept the window from reloading. Close this dialog, save your work, then use Reload now in the notice that stays open.'
      )
    case 'never-landed':
    case 'request-failed':
      return t('wslMove.result.reloadFailed', 'The window did not reload. Try again.')
  }
}

export function WslMoveResultBody({
  distro,
  result,
  blockers,
  reload,
  onReload,
  onReview,
  onClose
}: {
  distro: string
  result: WslMoveResult
  blockers: WslMoveBlockerView[]
  reload: WslMoveReloadState
  onReload: () => void
  onReview: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const activeWorkspaceKey = useAppStoreKey('activeWorkspaceKey')
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const openWorkspaceId = getActiveSidebarWorkspaceId(activeWorkspaceKey, activeWorktreeId)
  // The open workspace's terminals already started again.
  const leftAsleep =
    result.outcome === 'refused' &&
    result.putToSleepWorkspaceIds?.some((id) => id !== openWorkspaceId)
  const needsReload =
    result.outcome === 'moved' ||
    (result.outcome === 'refused' && result.code === 'wsl_move_finished_earlier_move')
  const failure = reloadFailure(reload, t)
  return (
    <>
      <div
        className="space-y-3 text-sm"
        data-testid="wsl-move-result"
        data-outcome={result.outcome}
      >
        {result.outcome === 'moved' ? (
          <>
            <p>
              {t(
                'wslMove.result.moved',
                'Reload this window to see the projects under the {{distro}} host. Orca backs up unsaved files before it reloads.',
                { distro }
              )}
            </p>
            {result.automationsPending?.length ? (
              <p data-testid="wsl-move-automations-pending">
                {result.automationsPending.length === 1
                  ? t(
                      'wslMove.result.automationsPendingOne',
                      'One automation is off on the host for now. Orca keeps asking the host to turn it back on.'
                    )
                  : t(
                      'wslMove.result.automationsPendingMany',
                      '{{n}} automations are off on the host for now. Orca keeps asking the host to turn them back on.',
                      { n: result.automationsPending.length }
                    )}
              </p>
            ) : null}
            {result.browserLoginsNotCopiedReason ? (
              <p>{wslMoveBrowserLoginsNotCopied(result.browserLoginsNotCopiedReason, t)}</p>
            ) : null}
            {result.droppedForMappedDrives?.length ? (
              <p data-testid="wsl-move-dropped-for-drives">
                {t(
                  'wslMove.result.droppedForMappedDrives',
                  'Not moved, because their drive letter no longer points into {{distro}}: {{names}}. Check the drive, then move them again.',
                  {
                    distro,
                    names: result.droppedForMappedDrives.map((project) => project.name).join(', ')
                  }
                )}
              </p>
            ) : null}
          </>
        ) : null}
        {result.outcome === 'reset' ? (
          <>
            <p>
              {t(
                'wslMove.result.reset',
                'The move stopped and everything was put back. The projects work on this computer as before; paused terminals start again when you open them.'
              )}
            </p>
            {result.detail ? (
              <p className="text-xs text-muted-foreground" data-testid="wsl-move-reset-reason">
                {t('wslMove.result.resetReason', 'Why it stopped: {{detail}}', {
                  detail: result.detail
                })}
              </p>
            ) : null}
          </>
        ) : null}
        {result.outcome === 'waiting-for-host' ? (
          <p>
            {t(
              'wslMove.result.waiting',
              'The move may have reached the {{distro}} host, but the host is not answering. These projects stay read-only here until it does. Connect the host in Settings, then open this dialog again and start a move: Orca finishes or undoes this one first.',
              { distro }
            )}
          </p>
        ) : null}
        {result.outcome === 'refused' ? (
          <div className="space-y-1">
            <p>{wslMoveRefusalMessage(result, distro, undefined, t)}</p>
            {result.reasons?.length ? (
              <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground wrap-anywhere">
                {result.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            ) : null}
            {leftAsleep ? (
              <p data-testid="wsl-move-left-asleep">
                {t(
                  'wslMove.result.leftAsleep',
                  'Some terminals were put to sleep. They start again when you open their workspace.'
                )}
              </p>
            ) : null}
          </div>
        ) : null}
        {blockers.length > 0 ? (
          <WslMoveBlockerList blockers={blockers} leftAsleep={leftAsleep} />
        ) : null}
        {failure ? (
          <p className="text-destructive" role="alert">
            {failure}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        {needsReload ? (
          <Button type="button" disabled={reload === 'reloading'} onClick={onReload}>
            {reload === 'reloading'
              ? t('wslMove.result.reloading', 'Reloading…')
              : t('wslMove.result.reload', 'Reload now')}
          </Button>
        ) : (
          <>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('wslMove.result.close', 'Close')}
            </Button>
            {result.outcome === 'refused' || result.outcome === 'reset' ? (
              <Button type="button" variant="outline" onClick={onReview}>
                {t('wslMove.result.review', 'Back to projects')}
              </Button>
            ) : null}
          </>
        )}
      </DialogFooter>
    </>
  )
}
