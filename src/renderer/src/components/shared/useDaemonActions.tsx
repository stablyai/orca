// @protected-copy
import React, { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'
import { DialogCancel, DialogError } from '../ui/dialog-parts'
import { useReplacedDialogCancelRef } from '../ui/use-replaced-dialog-cancel-ref'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { runKillAllTerminalSurfaces } from './kill-all-terminal-surfaces'
import { snapshotKillAllTerminalSurfaceIds } from '@/lib/workspace/ownership/kill-all-terminal-targets'

import { notifyTerminalServiceReachable } from './terminal-service-reachable'
import { showKillAllTerminalSurfacesResult } from './kill-all-terminal-result'

export type DaemonActionKind = 'restart' | 'killAll'

export type DaemonActionCallbacks = {
  // Keep optimistic list/badge ownership with callers by exposing mutation lifecycle callbacks.
  onKillAllStart?: () => void
  onKillAllError?: () => void
  onKillAllSettled?: () => void
  onRestartSettled?: (terminalsRestarted: boolean) => void
}

type PendingConfirm =
  | DaemonActionKind
  | {
      adoptedNonce: string
      relay?: 'review' | 'confirm'
      silent?: true
      olderServiceKept?: boolean
    }
  | null

export type DaemonActionsApi = {
  pending: PendingConfirm
  setPending: (kind: PendingConfirm) => void
  busyKind: DaemonActionKind | null
  isBusy: boolean
  /** The confirmed action failed outright; the dialog stays open to offer Try again. */
  error: string | null
  runRestart: () => Promise<void>
  runKillAll: () => Promise<void>
  runConfirmed: () => void
}

function olderServiceKeptText(): string {
  return translate(
    'components.shared.useDaemonActions.olderServiceKept',
    'An older terminal service keeps running with its terminals and agents, but Orca can’t reach them.'
  )
}

export function warnOlderServiceKept(): void {
  toast.warning(
    translate(
      'components.shared.useDaemonActions.restartedOlderServiceKept',
      'Terminal service restarted.'
    ),
    { description: olderServiceKeptText() }
  )
}

/** What the confirmation says ends, for every dialog that asks it. */
export function adoptedRestartText(olderServiceKept: boolean, t: Translate = translate): string {
  return olderServiceKept
    ? t(
        'components.shared.useDaemonActions.adoptedOlderKeptDescription',
        'Restarting ends your terminals and agents, including those with no open tab. Unsaved work will be lost. An older terminal service keeps running with its terminals and agents, but Orca can’t reach them.'
      )
    : t(
        'components.shared.useDaemonActions.adoptedDescription',
        'Orca connected to an existing terminal service. Restarting it will end its terminals and agents, including those with no open tab. Unsaved work will be lost.'
      )
}

export function useDaemonActions(callbacks?: DaemonActionCallbacks): DaemonActionsApi {
  const [pending, setPending] = useState<PendingConfirm>(null)
  const [busyKind, setBusyKind] = useState<DaemonActionKind | null>(null)
  const [error, setError] = useState<string | null>(null)
  const mountedRef = useMountedRef()
  const latestChoiceRef = useRef(0)
  /** The silent service answered or was replaced, so its panes reopen once the questions end. */
  const reopenPanesRef = useRef(false)

  const changePending = useCallback(
    (kind: PendingConfirm): void => {
      setError(null)
      const choice = ++latestChoiceRef.current
      if (kind !== 'restart') {
        if (kind === null && reopenPanesRef.current) {
          reopenPanesRef.current = false
          notifyTerminalServiceReachable()
        }
        setPending(kind)
        return
      }
      // A service known not to answer needs one question, bound to that exact process.
      void window.api.pty.management
        .confirmSilentRestart()
        .catch(() => null)
        .then((adoptedNonce) => {
          if (mountedRef.current && choice === latestChoiceRef.current) {
            setPending(adoptedNonce ? { adoptedNonce, silent: true } : 'restart')
          }
        })
    },
    [mountedRef]
  )

  // Keep it open on failure so the same confirmation can retry in place.
  const settlePendingAction = useCallback(
    (failure: string | null, next?: NonNullable<PendingConfirm>): void => {
      if (!mountedRef.current) {
        return
      }
      setBusyKind(null)
      setError(failure)
      if (next) {
        setPending(next)
      } else if (failure === null) {
        setPending(null)
      }
    },
    [mountedRef]
  )

  const runRestart = useCallback(async () => {
    setBusyKind('restart')
    setError(null)
    const approval = pending && typeof pending === 'object' ? pending : undefined
    let outcome: string | null = approval?.relay
      ? translate(
          'components.shared.useDaemonActions.relayRetryFailed',
          'Couldn’t reach the agent relay. Try again.'
        )
      : translate(
          'components.shared.useDaemonActions.restartFailed',
          'Couldn’t restart the terminal service.'
        )
    let next: NonNullable<PendingConfirm> | undefined
    let terminalsRestarted = false
    try {
      const result = await window.api.pty.management.restart(approval?.adoptedNonce)
      terminalsRestarted = result.success || result.reason === 'relay-failed'
      if ((result.success || result.reason === 'relay-failed') && result.olderServiceKept) {
        warnOlderServiceKept()
      }
      if (terminalsRestarted) {
        reopenPanesRef.current = false
        notifyTerminalServiceReachable()
      }
      if (
        !result.success &&
        approval?.silent &&
        (result.reason === 'confirmation-required' || result.reason === 'stale')
      ) {
        reopenPanesRef.current = true
      }
      if (result.success) {
        outcome = null
        if (result.olderServiceKept) {
          return
        }
        toast.success(
          approval?.relay
            ? translate(
                'components.shared.useDaemonActions.relayDone',
                'Agent relay restart complete.'
              )
            : translate('auto.components.shared.useDaemonActions.0e9da1b98e', 'Daemon restarted.')
        )
      } else if (result.reason === 'confirmation-required') {
        next = {
          adoptedNonce: result.adoptedNonce,
          relay: approval?.relay ? 'confirm' : undefined,
          olderServiceKept: result.olderServiceKept
        }
        outcome = null
      } else if (result.reason === 'relay-failed') {
        next = { adoptedNonce: result.relayNonce, relay: 'review' }
        outcome = null
      } else if (result.reason === 'stale') {
        if (approval?.relay) {
          outcome = null
          toast.warning(
            translate(
              'components.shared.useDaemonActions.relayExpired',
              'The relay restart request expired. The terminal service has already restarted.'
            )
          )
          return
        }
        next = 'restart'
        outcome = translate(
          'components.shared.useDaemonActions.serviceChanged',
          'The terminal service changed. Review the restart again.'
        )
      }
    } catch (err) {
      console.error('[terminal-service] restart failed:', err)
    } finally {
      settlePendingAction(outcome, next)
      if (mountedRef.current) {
        callbacks?.onRestartSettled?.(terminalsRestarted)
      }
    }
  }, [callbacks, settlePendingAction, mountedRef, pending])

  const runKillAll = useCallback(async () => {
    // Snapshot confirmed surfaces before callbacks/awaits so newly created tabs stay outside the destructive scope.
    const targetSurfaceIds = snapshotKillAllTerminalSurfaceIds()
    setBusyKind('killAll')
    setError(null)
    callbacks?.onKillAllStart?.()
    let outcome: string | null = null
    try {
      const summary = await runKillAllTerminalSurfaces(targetSurfaceIds)
      if (summary.daemon.status === 'rejected' && mountedRef.current) {
        callbacks?.onKillAllError?.()
      }
      showKillAllTerminalSurfacesResult(summary)
    } catch (err) {
      if (mountedRef.current) {
        callbacks?.onKillAllError?.()
      }
      console.error('[terminal-service] kill all sessions failed:', err)
      outcome = translate(
        'auto.components.shared.useDaemonActions.e8f25bd903',
        'Couldn’t finish terminal cleanup.'
      )
    } finally {
      settlePendingAction(outcome)
      if (mountedRef.current) {
        callbacks?.onKillAllSettled?.()
      }
    }
  }, [callbacks, settlePendingAction, mountedRef])

  const runConfirmed = useCallback(() => {
    if (pending === 'restart' || (pending && typeof pending === 'object')) {
      void runRestart()
    } else if (pending === 'killAll') {
      void runKillAll()
    }
  }, [pending, runRestart, runKillAll])

  return {
    pending,
    setPending: changePending,
    busyKind,
    isBusy: busyKind !== null,
    error,
    runRestart,
    runKillAll,
    runConfirmed
  }
}

type DaemonActionCopy = {
  title: string
  description: string
  confirmLabel: string
  busyLabel: string
}

function getCopy(kind: NonNullable<PendingConfirm>, t: Translate = translate): DaemonActionCopy {
  if (typeof kind === 'object' && kind.relay) {
    return {
      title:
        kind.relay === 'review'
          ? t(
              'components.shared.useDaemonActions.relayFailed',
              'Terminal service restarted, but the agent relay didn’t restart.'
            )
          : t('components.shared.useDaemonActions.relayTitle', 'Restart the agent relay?'),
      description:
        kind.relay === 'review'
          ? t(
              'components.shared.useDaemonActions.relayReview',
              'Check the relay again without restarting your terminals. Orca will ask before stopping any running agents.'
            )
          : t(
              'components.shared.useDaemonActions.relayConfirm',
              'Restarting the relay will stop its running agents. Unsaved work will be lost. Your terminals will stay open.'
            ),
      confirmLabel:
        kind.relay === 'review'
          ? t('components.shared.useDaemonActions.checkRelay', 'Check relay')
          : t('components.shared.useDaemonActions.restartRelay', 'Restart relay'),
      busyLabel:
        kind.relay === 'review'
          ? t('components.shared.useDaemonActions.checkingRelay', 'Checking…')
          : t('auto.components.shared.useDaemonActions.busyRestarting', 'Restarting…')
    }
  }
  if (typeof kind === 'object' && kind.silent) {
    return {
      title: t(
        'auto.components.shared.useDaemonActions.922548bc66',
        'Restart the terminal service?'
      ),
      description: t(
        'components.shared.useDaemonActions.silentDescription',
        'The terminal service isn’t responding. Restarting it ends the terminals and agents it runs, including those with no open tab, and any you opened since it stopped responding. Unsaved work will be lost. Terminals on remote hosts are not affected.'
      ),
      confirmLabel: t('auto.components.shared.useDaemonActions.confirmRestart', 'Restart'),
      busyLabel: t('auto.components.shared.useDaemonActions.busyRestarting', 'Restarting…')
    }
  }
  if (typeof kind === 'object') {
    return {
      title: t(
        'components.shared.useDaemonActions.adoptedTitle',
        'Restart the running terminal service?'
      ),
      description: adoptedRestartText(kind.olderServiceKept === true, t),
      confirmLabel: t('auto.components.shared.useDaemonActions.confirmRestart', 'Restart'),
      busyLabel: t('auto.components.shared.useDaemonActions.busyRestarting', 'Restarting…')
    }
  }
  if (kind === 'restart') {
    return {
      title: t(
        'auto.components.shared.useDaemonActions.922548bc66',
        'Restart the terminal service?'
      ),
      description: t(
        'components.shared.useDaemonActions.restartDescription',
        'Restarting ends everything running in your open terminals, including agents. Unsaved work will be lost. Terminals on remote hosts are not affected.'
      ),
      confirmLabel: t('auto.components.shared.useDaemonActions.confirmRestart', 'Restart'),
      busyLabel: t('auto.components.shared.useDaemonActions.busyRestarting', 'Restarting…')
    }
  }
  return {
    title: t('auto.components.shared.useDaemonActions.1bbea41a77', 'Kill all terminal sessions?'),
    description: t(
      'components.shared.useDaemonActions.killAllSessionsDescription',
      'Ends every terminal session and its agents, including ones with no open tab. Unsaved work is lost.'
    ),
    confirmLabel: t('auto.components.shared.useDaemonActions.confirmKillAll', 'Kill all sessions'),
    busyLabel: t('auto.components.shared.useDaemonActions.busyKilling', 'Killing…')
  }
}

export function DaemonActionDialog({ api }: { api: DaemonActionsApi }): React.JSX.Element {
  const t = useTranslate()
  const { pending, setPending, isBusy, error, runConfirmed } = api
  const copy = pending ? getCopy(pending, t) : null
  const cancelRef = useReplacedDialogCancelRef(pending)
  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open && !isBusy) {
          setPending(null)
        }
      }}
    >
      <DialogContent
        size="confirm"
        busy={isBusy}
        initialFocus="cancel"
        className="z-[80]"
        overlayClassName="z-[80]"
      >
        {copy ? (
          <>
            <DialogHeader>
              <DialogTitle>{copy.title}</DialogTitle>
              <DialogDescription>{copy.description}</DialogDescription>
            </DialogHeader>
            {error ? <DialogError>{error}</DialogError> : null}
            <DialogFooter>
              <DialogCancel ref={cancelRef}>
                {t('auto.components.shared.useDaemonActions.01af244097', 'Cancel')}
              </DialogCancel>
              <Button
                size="sm"
                variant={
                  typeof pending === 'object' && pending?.relay === 'review'
                    ? 'default'
                    : 'destructive'
                }
                onClick={runConfirmed}
                disabled={isBusy}
              >
                {isBusy ? copy.busyLabel : copy.confirmLabel}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
