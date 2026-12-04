import type React from 'react'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Progress } from '@/components/ui/progress'
import { useAppStore } from '@/store/index'
import {
  useRemoteServerUpdateActionable,
  useRemoteServerUpdateWithdrawn
} from '@/runtime/hosts/updates/use-remote-server-update-actionable'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import {
  checkCoversRemoteServerInventory,
  type RemoteServerUpdateCheck
} from '@/store/slices/runtime-host-updates/remote-server-update-check-coverage'
import { useTranslate } from '@/i18n/use-translate'
import { RemoteServerUpdateStatus } from './RemoteServerUpdateStatus'
import { isRemoteServerUpdateRetry } from '@/store/slices/runtime-host-updates/remote-server-update-eligibility'
import {
  getRemoteServerEntryHelp as entryHelp,
  getRemoteServerVersionDescription as versionDescription
} from './remote-server-update-entry-copy'

let getUpdateDialogTrigger: (() => HTMLElement | null) | undefined

export function openRemoteServerUpdateDialog(getTrigger: () => HTMLElement | null): void {
  const state = useAppStore.getState()
  if (!state.remoteServerUpdateDialogOpen) {
    getUpdateDialogTrigger = getTrigger
    state.setRemoteServerUpdateDialogOpen(true)
  }
}

function restoreUpdateDialogFocus(event: Event): void {
  const trigger = getUpdateDialogTrigger?.()
  getUpdateDialogTrigger = undefined
  if (trigger?.isConnected) {
    event.preventDefault()
    trigger.focus()
  }
}

/** An offline error is the raw socket error plus network tips; one plain line leads, the raw text is collapsed. */
function OfflineServerHelp({ details }: { details: string | null }): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  return (
    <div className="space-y-1.5 text-xs text-muted-foreground">
      <p className="break-words">
        {t(
          'auto.components.settings.RemoteServerUpdateDialog.offlineHelp',
          'Orca couldn’t reach this server.'
        )}
        {details ? (
          <>
            {' '}
            <Button
              type="button"
              variant="link-muted"
              size="inlineText"
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
            >
              {open
                ? t('auto.components.settings.RemoteServerUpdateDialog.hideDetails', 'Hide details')
                : t(
                    'auto.components.settings.RemoteServerUpdateDialog.showDetails',
                    'Show details'
                  )}
            </Button>
          </>
        ) : null}
      </p>
      {details && open ? (
        <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded bg-muted px-2 py-1.5 font-mono text-2xs scrollbar-sleek">
          {details}
        </pre>
      ) : null}
    </div>
  )
}

function ServerUpdateRow({
  entry,
  canUpdate,
  withdrawn,
  disabled,
  onUpdate
}: {
  entry: RemoteServerUpdateEntry
  canUpdate: boolean
  withdrawn: boolean
  disabled: boolean
  onUpdate: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const help = withdrawn ? null : entryHelp(entry, t)
  return (
    <div className="space-y-2 px-3 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{entry.name}</span>
            <RemoteServerUpdateStatus entry={entry} compact withdrawn={withdrawn} />
          </div>
          <p className="text-xs text-muted-foreground">
            {versionDescription(withdrawn ? { ...entry, targetVersion: null } : entry, t)}
          </p>
        </div>
        {canUpdate ? (
          <Button type="button" variant="outline" size="xs" onClick={onUpdate} disabled={disabled}>
            {isRemoteServerUpdateRetry(entry)
              ? t('auto.components.settings.RemoteServerUpdateDialog.retry', 'Retry')
              : t('auto.components.settings.RemoteServerUpdateDialog.update', 'Update server')}
          </Button>
        ) : null}
      </div>
      {!withdrawn && entry.phase === 'downloading' && entry.progress !== null ? (
        <Progress
          value={entry.progress}
          aria-label={t(
            'auto.components.settings.RemoteServerUpdateDialog.downloadProgress',
            '{{value0}} download progress',
            { value0: entry.name }
          )}
        />
      ) : null}
      {!withdrawn && entry.phase === 'offline' ? (
        <OfflineServerHelp details={entry.error} />
      ) : help ? (
        <p
          className={
            entry.phase === 'failed'
              ? 'text-xs break-words text-destructive'
              : 'text-xs break-words text-muted-foreground'
          }
        >
          {help}
        </p>
      ) : null}
    </div>
  )
}

export function RemoteServerUpdateDialog(): React.JSX.Element {
  const t = useTranslate()
  const open = useAppStore((state) => state.remoteServerUpdateDialogOpen)
  const setOpen = useAppStore((state) => state.setRemoteServerUpdateDialogOpen)
  const entryMap = useAppStore((state) => state.remoteServerUpdates)
  const runtimeEnvironments = useAppStore((state) => state.runtimeEnvironments)
  const entries = [...entryMap.values()]
  const checking = useAppStore((state) => state.remoteServerUpdatesChecking)
  const running = useAppStore((state) => state.remoteServerUpdatesRunning)
  const refresh = useAppStore((state) => state.refreshRemoteServerUpdates)
  const start = useAppStore((state) => state.startRemoteServerUpdates)
  const actionable = useRemoteServerUpdateActionable()
  const isWithdrawn = useRemoteServerUpdateWithdrawn()
  const eligible = entries.filter(actionable)
  const liveTabCount = eligible.reduce((total, entry) => total + entry.liveTabCount, 0)
  const liveLeafCount = eligible.reduce((total, entry) => total + entry.liveLeafCount, 0)
  const liveTabLabel =
    liveTabCount === 1
      ? t('auto.components.settings.RemoteServerUpdateDialog.liveTabOne', '1 live tab')
      : t('auto.components.settings.RemoteServerUpdateDialog.liveTabs', '{{value0}} live tabs', {
          value0: liveTabCount
        })
  const liveLeafLabel =
    liveLeafCount === 1
      ? t('auto.components.settings.RemoteServerUpdateDialog.livePaneOne', '1 live pane')
      : t('auto.components.settings.RemoteServerUpdateDialog.livePanes', '{{value0}} live panes', {
          value0: liveLeafCount
        })

  // Updates act only on targets and live-session counts this dialog checked itself: it owns the
  // check its own refresh returned, for the current revision and full displayed inventory. A
  // refresh skipped because an update was running is retried once that work ends; a failed one
  // waits for Retry. The opening id is bumped synchronously by the store on every open and close,
  // so a check or failure from an earlier opening never counts for this one.
  const revision = useAppStore((state) => state.remoteServerUpdatesCheckRevision)
  const openingId = useAppStore((state) => state.remoteServerUpdateDialogOpeningId)
  const [owned, setOwned] = useState<{ check: RemoteServerUpdateCheck; openingId: number } | null>(
    null
  )
  const [failedIn, setFailedIn] = useState<number | null>(null)
  // The store clears `checking` before this dialog receives the check its refresh returned, so the
  // dialog tracks its own refresh until it settles; otherwise that gap starts another check.
  const [refreshingIn, setRefreshingIn] = useState<number | null>(null)
  const refreshFailed = failedIn === openingId
  const currentCheck =
    owned?.openingId === openingId &&
    owned.check.revision === revision &&
    checkCoversRemoteServerInventory(owned.check, entries, runtimeEnvironments)
      ? owned.check
      : null
  const allCurrent =
    entries.length > 0 &&
    currentCheck !== null &&
    !checking &&
    !running &&
    entries.every(
      (entry) => !isWithdrawn(entry) && (entry.phase === 'current' || entry.phase === 'updated')
    )
  const runRefresh = useCallback((): void => {
    const store = useAppStore.getState()
    if (store.remoteServerUpdatesRunning) {
      return
    }
    const startedIn = store.remoteServerUpdateDialogOpeningId
    setFailedIn(null)
    setRefreshingIn(startedIn)
    const stillCurrent = (): boolean =>
      useAppStore.getState().remoteServerUpdateDialogOpeningId === startedIn
    const onReject = (): void => {
      if (stillCurrent()) {
        setRefreshingIn(null)
        setFailedIn(startedIn)
      }
    }
    const adoptCheck = (
      check: RemoteServerUpdateCheck | undefined,
      allowFollowUp: boolean
    ): void => {
      if (!stillCurrent()) {
        return
      }
      // A refresh that settles with no check (skipped behind other work) is a failed one for this
      // opening: offer Retry instead of waiting on a check that will never arrive.
      if (!check) {
        onReject()
        return
      }
      const latest = useAppStore.getState()
      if (
        checkCoversRemoteServerInventory(
          check,
          [...latest.remoteServerUpdates.values()],
          latest.runtimeEnvironments
        )
      ) {
        setRefreshingIn(null)
        setOwned({ check, openingId: startedIn })
        return
      }
      // A scoped pass, or one that missed a server listed meanwhile, never authorizes the list:
      // run one full pass of our own. If even that misses a server, offer Retry, not a stuck wait.
      if (allowFollowUp) {
        void refresh().then((followUp) => adoptCheck(followUp, false), onReject)
      } else {
        onReject()
      }
    }
    void refresh(undefined, { joinInFlight: 'full' }).then(
      (check) => adoptCheck(check, true),
      onReject
    )
  }, [refresh, setFailedIn])
  // Each opening gets its own check (joining an explicit Check already in flight without queuing
  // a plain second pass), so the opening id is a dependency too.
  const needsCheck =
    open && currentCheck === null && !refreshFailed && refreshingIn !== openingId && !running
  useEffect(() => {
    if (needsCheck) {
      runRefresh()
    }
  }, [needsCheck, openingId, runRefresh])
  const updatesBlocked = currentCheck === null || checking || running

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        className="flex max-h-[min(720px,calc(100vh-2rem))] flex-col sm:max-w-2xl"
        onCloseAutoFocus={restoreUpdateDialogFocus}
      >
        <DialogHeader>
          <DialogTitle>
            {t(
              'auto.components.settings.RemoteServerUpdateDialog.dca6780b3a',
              'Update remote Orca servers'
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.settings.RemoteServerUpdateDialog.description',
              'Review paired servers and update supported installs from this Orca client.'
            )}
          </DialogDescription>
        </DialogHeader>

        {eligible.length > 0 && (liveTabCount > 0 || liveLeafCount > 0) ? (
          <div className="flex gap-2 rounded-lg border border-border bg-muted/40 p-3 text-xs">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p>
              {t(
                'auto.components.settings.RemoteServerUpdateDialog.restartWarning',
                'Updating restarts these servers. {{value0}} and {{value1}} may briefly disconnect.',
                { value0: liveTabLabel, value1: liveLeafLabel }
              )}
            </p>
          </div>
        ) : null}

        <div className="scrollbar-sleek min-h-0 overflow-y-auto rounded-lg border border-border/50 bg-card/30">
          {entries.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-muted-foreground">
              {checking ? (
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="size-4 animate-spin" />
                  {t(
                    'auto.components.settings.RemoteServerUpdateDialog.checking',
                    'Checking paired servers…'
                  )}
                </span>
              ) : refreshFailed ? null : (
                // A failed check says nothing about pairing; its error line below says what happened.
                t(
                  'auto.components.settings.RemoteServerUpdateDialog.empty',
                  'No paired Remote Orca Servers.'
                )
              )}
            </div>
          ) : (
            <div className="divide-y divide-border/50">
              {entries.map((entry) => (
                <ServerUpdateRow
                  key={entry.environmentId}
                  entry={entry}
                  canUpdate={actionable(entry)}
                  withdrawn={isWithdrawn(entry)}
                  disabled={updatesBlocked}
                  onUpdate={() => {
                    if (currentCheck) {
                      void start([entry.environmentId], currentCheck)
                    }
                  }}
                />
              ))}
            </div>
          )}
        </div>

        {checking ? (
          <div className="inline-flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            {t(
              'auto.components.settings.RemoteServerUpdateDialog.checking',
              'Checking paired servers…'
            )}
          </div>
        ) : refreshFailed ? (
          <p className="text-xs text-destructive">
            {t(
              'auto.components.settings.RemoteServerUpdateDialog.refreshFailed',
              'Could not check paired servers.'
            )}{' '}
            <Button
              type="button"
              variant="link"
              size="inlineInherit"
              disabled={running}
              onClick={() => setFailedIn(null)}
            >
              {t('auto.components.settings.RemoteServerUpdateDialog.retry', 'Retry')}
            </Button>
          </p>
        ) : allCurrent ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.RemoteServerUpdateDialog.noUpdates',
              'All servers are up to date.'
            )}
          </p>
        ) : null}

        {eligible.length > 1 ? (
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              autoFocus={eligible.length > 0}
              onClick={() => {
                if (currentCheck) {
                  void start(undefined, currentCheck)
                }
              }}
              disabled={updatesBlocked}
            >
              {t(
                'auto.components.settings.RemoteServerUpdateDialog.updateAll',
                'Update all ({{value0}})',
                { value0: eligible.length }
              )}
            </Button>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

export default RemoteServerUpdateDialog
