import React, { useCallback, useState } from 'react'
import { CircleCheck, CircleDashed, LoaderCircle } from 'lucide-react'
import type { PtyManagementFolderAccessMismatch } from '../../../../preload/api/terminal/pty-management-api'
import { isMacTccFolderClass } from '../../../../shared/telemetry/daemon-adoption-telemetry'
import { useMountedRef } from '@/hooks/useMountedRef'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { track } from '@/diagnostics/telemetry/telemetry'
import { useMacFolderAccessFixStore } from '@/store/terminals/folder-access/mac-folder-access-fix'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'
import {
  DaemonActionDialog,
  adoptedRestartText,
  olderServiceKeptText,
  useDaemonActions,
  warnOlderServiceKept,
  type DaemonActionsApi
} from './useDaemonActions'
import { macFolderAccessFolderName } from './mac-folder-access-folder-name'

const FILES_AND_FOLDERS_PANE = { id: 'files-and-folders' } as const

type RestartState = 'idle' | 'busy' | 'done' | 'failed' | 'stale'
/** 'probed': the reset ran and a fresh probe answered; the verdict itself is on the mismatch. */
type ResetState = 'idle' | 'busy' | 'probed' | 'failed'

function Step({
  done,
  label,
  helper
}: {
  done: boolean
  label: string
  helper?: string
}): React.JSX.Element {
  return (
    <li className="flex items-start gap-2">
      {done ? (
        <CircleCheck className="mt-0.5 size-4 shrink-0 text-status-success" aria-hidden="true" />
      ) : (
        <CircleDashed className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm text-foreground">{label}</span>
        {helper ? <span className="text-xs text-muted-foreground">{helper}</span> : null}
      </div>
    </li>
  )
}

/** Only Documents/Desktop/Downloads have per-app TCC rows that tccutil can reset. */
function canResetPermission(mismatch: PtyManagementFolderAccessMismatch): boolean {
  return mismatch.freshDaemonAccess === 'denied' && isMacTccFolderClass(mismatch.cwdClass)
}

function allowStepHelper(
  mismatch: PtyManagementFolderAccessMismatch,
  t: Translate = translate
): string | undefined {
  // An unanswered probe cannot establish a missing grant.
  if (mismatch.freshDaemonAccess === 'unknown') {
    return t(
      'auto.components.shared.MacFolderAccessFixDialog.stepAllowUnknown',
      'Couldn’t verify. Skip if already allowed.'
    )
  }
  // The toggle is already on; explain the reset only when one is available.
  if (canResetPermission(mismatch)) {
    return t(
      'auto.components.shared.MacFolderAccessFixDialog.stepAllowDenied',
      'Orca is already allowed, but macOS isn’t applying it to the terminal service. Reset asks macOS for the permission again. Click Allow when it prompts.'
    )
  }
  return undefined
}

function FixSteps({
  mismatch,
  restartState,
  resetState,
  olderServiceKept,
  folder
}: {
  mismatch: PtyManagementFolderAccessMismatch
  restartState: RestartState
  resetState: ResetState
  olderServiceKept: boolean
  folder: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <ol className="flex flex-col gap-3">
        <Step
          done={mismatch.freshDaemonAccess === 'allowed' || restartState === 'done'}
          label={
            canResetPermission(mismatch)
              ? t(
                  'auto.components.shared.MacFolderAccessFixDialog.stepReallow',
                  'Re-allow Orca for your {{folder}}',
                  { folder }
                )
              : t(
                  'auto.components.shared.MacFolderAccessFixDialog.stepAllow',
                  'Allow Orca under Files and Folders'
                )
          }
          helper={restartState === 'done' ? undefined : allowStepHelper(mismatch, t)}
        />
        <Step
          done={restartState === 'done'}
          label={t(
            'auto.components.shared.MacFolderAccessFixDialog.stepRestart',
            'Restart Orca’s terminal service'
          )}
          helper={
            restartState === 'done'
              ? undefined
              : t(
                  'auto.components.shared.MacFolderAccessFixDialog.restartConsequence',
                  'Open terminals and agents will restart.'
                )
          }
        />
      </ol>
      {restartState === 'done' && olderServiceKept ? (
        <p className="text-sm text-status-warning-text">{olderServiceKeptText(t)}</p>
      ) : null}
      {restartState === 'stale' ? (
        <p className="text-sm text-muted-foreground">
          {t(
            'components.shared.useDaemonActions.serviceChanged',
            'The terminal service changed. Review the restart again.'
          )}
        </p>
      ) : null}
      {restartState === 'failed' ? (
        <p className="text-sm text-destructive">
          {t(
            'auto.components.shared.MacFolderAccessFixDialog.restartFailed',
            'Restart failed. Try again from Settings → Terminal → Manage Sessions.'
          )}
        </p>
      ) : null}
      {resetState === 'failed' && mismatch.freshDaemonAccess !== 'allowed' ? (
        <p className="text-sm text-destructive">
          {t(
            'auto.components.shared.MacFolderAccessFixDialog.resetFailed',
            'Couldn’t reset the permission. Use System Settings instead.'
          )}
        </p>
      ) : null}
      {resetState === 'probed' && mismatch.freshDaemonAccess === 'denied' ? (
        <p className="text-sm text-muted-foreground">
          {t(
            'auto.components.shared.MacFolderAccessFixDialog.resetStillBlocked',
            'Still blocked after the reset.'
          )}
        </p>
      ) : null}
    </>
  )
}

function FixFooter({
  mismatch,
  restartState,
  resetState,
  onCancel,
  onOpenSettings,
  onReset,
  onRestart
}: {
  mismatch: PtyManagementFolderAccessMismatch
  restartState: RestartState
  resetState: ResetState
  onCancel: () => void
  onOpenSettings: () => void
  onReset: () => void
  onRestart: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const busy = restartState === 'busy' || resetState === 'busy'
  const openSettingsLabel = t(
    'auto.components.shared.MacFolderAccessFixDialog.openSystemSettings',
    'Open System Settings'
  )
  if (restartState === 'done') {
    return (
      <Button size="sm" onClick={onCancel}>
        {t('auto.components.shared.MacFolderAccessFixDialog.done', 'Done')}
      </Button>
    )
  }
  // Restart cannot help a denied fresh daemon; offer reset as the sole primary remedy.
  if (canResetPermission(mismatch)) {
    // System Settings is the fallback: it appears only once the reset has settled without helping.
    const resetSettled = resetState === 'probed' || resetState === 'failed'
    return (
      <>
        {resetSettled ? (
          <Button variant="ghost" size="sm" onClick={onOpenSettings} disabled={busy}>
            {openSettingsLabel}
          </Button>
        ) : (
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
            {t('auto.components.shared.MacFolderAccessFixDialog.cancel', 'Cancel')}
          </Button>
        )}
        <Button size="sm" onClick={onReset} disabled={busy}>
          {resetState === 'busy' ? <LoaderCircle className="size-4 animate-spin" /> : null}
          {resetState === 'busy'
            ? t('auto.components.shared.MacFolderAccessFixDialog.resetting', 'Resetting…')
            : t('auto.components.shared.MacFolderAccessFixDialog.reset', 'Reset permission')}
        </Button>
      </>
    )
  }
  // Without a resettable TCC row, only System Settings can resolve the denial before restart.
  if (mismatch.freshDaemonAccess === 'denied') {
    return (
      <>
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
          {t('auto.components.shared.MacFolderAccessFixDialog.cancel', 'Cancel')}
        </Button>
        <Button size="sm" onClick={onOpenSettings} disabled={busy}>
          {openSettingsLabel}
        </Button>
      </>
    )
  }
  return (
    <>
      {mismatch.freshDaemonAccess === 'unknown' ? (
        <Button variant="ghost" size="sm" onClick={onOpenSettings} disabled={busy}>
          {openSettingsLabel}
        </Button>
      ) : (
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
          {t('auto.components.shared.MacFolderAccessFixDialog.cancel', 'Cancel')}
        </Button>
      )}
      <Button size="sm" onClick={onRestart} disabled={busy}>
        {restartState === 'busy' ? <LoaderCircle className="size-4 animate-spin" /> : null}
        {restartState === 'busy'
          ? t('auto.components.shared.MacFolderAccessFixDialog.restarting', 'Restarting…')
          : t('auto.components.shared.MacFolderAccessFixDialog.restart', 'Restart')}
      </Button>
    </>
  )
}

/** Grant access before restarting; focus-time probes detect when the first step succeeds. */
function FolderAccessFix({
  mismatch,
  setPending
}: {
  setPending: DaemonActionsApi['setPending']
  mismatch: PtyManagementFolderAccessMismatch
}): React.JSX.Element {
  const t = useTranslate()
  const close = useMacFolderAccessFixStore((s) => s.close)
  const applyVerdict = useMacFolderAccessFixStore((s) => s.applyVerdict)
  const retireNotice = useMacFolderAccessFixStore((s) => s.retireNotice)
  const [restartState, setRestartState] = useState<RestartState>('idle')
  const [adoptedNonce, setAdoptedNonce] = useState<string>()
  const [olderServiceKept, setOlderServiceKept] = useState(false)
  const [resetState, setResetState] = useState<ResetState>('idle')
  const mountedRef = useMountedRef()
  const { cwdClass, daemonScope } = mismatch

  const onOpenSettings = useCallback((): void => {
    track('daemon_folder_access_notice', { action: 'settings_opened', cwd_class: cwdClass })
    void window.api?.developerPermissions?.openSettings(FILES_AND_FOLDERS_PANE)
  }, [cwdClass])

  const onReset = useCallback(async (): Promise<void> => {
    track('daemon_folder_access_notice', { action: 'reset_clicked', cwd_class: cwdClass })
    setResetState('busy')
    try {
      const result = await window.api.pty.management.resetFolderAccess()
      if (!mountedRef.current) {
        return
      }
      if (result.outcome !== 'probed') {
        setResetState('failed')
        return
      }
      setResetState('probed')
      // Null evidence means the daemon was replaced; applyVerdict unmounts this obsolete remedy.
      applyVerdict(result.mismatch)
    } catch {
      if (mountedRef.current) {
        setResetState('failed')
      }
    }
  }, [applyVerdict, cwdClass, mountedRef])

  const onRestart = useCallback(async (): Promise<void> => {
    track('daemon_folder_access_notice', { action: 'restart_clicked', cwd_class: cwdClass })
    setRestartState('busy')
    try {
      const result = await window.api.pty.management.restart(adoptedNonce)
      if (!result.success && result.reason === 'relay-failed') {
        if (result.olderServiceKept) {
          warnOlderServiceKept()
        }
        setPending({ adoptedNonce: result.relayNonce, relay: 'review' })
        retireNotice(daemonScope)
        if (mountedRef.current) {
          close()
        }
        return
      }
      if (!mountedRef.current) {
        // A cleared verdict can close this dialog mid-restart, taking its inline warning with it.
        if (result.success && result.olderServiceKept) {
          warnOlderServiceKept()
        }
        return
      }
      if (!result.success && result.reason === 'stale') {
        setAdoptedNonce(undefined)
        setRestartState('stale')
        return
      }
      if (!result.success && result.reason === 'confirmation-required') {
        setAdoptedNonce(result.adoptedNonce)
        setOlderServiceKept(result.olderServiceKept === true)
        setRestartState('idle')
        return
      }
      setRestartState(result.success ? 'done' : 'failed')
      if (result.success) {
        setAdoptedNonce(undefined)
        setOlderServiceKept(result.olderServiceKept === true)
        // The replaced daemon will never be polled again; retire its toast without counting dismissal.
        retireNotice(daemonScope)
      }
    } catch {
      if (mountedRef.current) {
        setRestartState('failed')
      }
    }
  }, [adoptedNonce, close, cwdClass, daemonScope, mountedRef, retireNotice, setPending])

  const folder = macFolderAccessFolderName(cwdClass, t)
  const busy = restartState === 'busy' || resetState === 'busy'
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) {
          close()
        }
      }}
    >
      <DialogContent
        className="max-w-md"
        showCloseButton={!busy}
        onPointerDownOutside={(event) => {
          if (busy) {
            event.preventDefault()
          }
        }}
        onEscapeKeyDown={(event) => {
          if (busy) {
            event.preventDefault()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t(
              'auto.components.shared.MacFolderAccessFixDialog.title',
              'Fix access to your {{folder}}',
              { folder }
            )}
          </DialogTitle>
          <DialogDescription>
            {adoptedNonce
              ? adoptedRestartText(olderServiceKept, t)
              : t(
                  'auto.components.shared.MacFolderAccessFixDialog.lead',
                  'macOS is blocking Orca’s terminal service from this folder.'
                )}
          </DialogDescription>
        </DialogHeader>
        <FixSteps
          mismatch={mismatch}
          restartState={restartState}
          resetState={resetState}
          olderServiceKept={olderServiceKept}
          folder={folder}
        />
        <DialogFooter>
          <FixFooter
            mismatch={mismatch}
            restartState={restartState}
            resetState={resetState}
            onCancel={close}
            onOpenSettings={onOpenSettings}
            onReset={() => void onReset()}
            onRestart={() => void onRestart()}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Limit the remedy to its original evidence scope so stale phases cannot outlive it. */
export function MacFolderAccessFixDialog(): React.JSX.Element | null {
  const mismatch = useMacFolderAccessFixStore((s) => s.mismatch)
  const openScope = useMacFolderAccessFixStore((s) => s.openScope)
  const relayActions = useDaemonActions()
  if (relayActions.pending) {
    return <DaemonActionDialog api={relayActions} />
  }
  if (!mismatch || !openScope) {
    return null
  }
  return (
    <FolderAccessFix key={openScope} mismatch={mismatch} setPending={relayActions.setPending} />
  )
}
