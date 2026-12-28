import type React from 'react'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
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
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRemoteServerUpdates } from '@/runtime/hosts/updates/use-remote-server-updates'
import {
  isRemoteServerBatchUpdatable,
  type RemoteServerUpdateEntry
} from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { isRemoteServerCurrentButOlderThanClient } from '../../../../../../shared/remote-runtime/host-updates/remote-server-version-skew'
import type { RemoteServerUpdateCheck } from '@/store/slices/runtime-host-updates/remote-server-updates'
import type { UpdateCheckOptions } from '../../../../../../shared/updater/update-status-types'
import { useTranslate } from '@/i18n/use-translate'
import { RemoteServerUpdateStatus } from './RemoteServerUpdateStatus'
import {
  getRemoteServerEntryHelp as entryHelp,
  getRemoteServerVersionDescription as versionDescription
} from './remote-server-update-entry-copy'
import { appStoreActions } from '@/store/actions'

let getUpdateDialogTrigger: (() => HTMLElement | null) | undefined
// A modifier-click's release track, for the checks of the opening it started.
let openingCheckOptions: { openingId: number; options: UpdateCheckOptions } | undefined

export function openRemoteServerUpdateDialog(
  getTrigger: () => HTMLElement | null,
  checkOptions?: UpdateCheckOptions
): void {
  const state = useAppStore.getState()
  if (!state.remoteServerUpdateDialogOpen) {
    getUpdateDialogTrigger = getTrigger
    state.setRemoteServerUpdateDialogOpen(true)
    const { remoteServerUpdateDialogOpeningId } = useAppStore.getState()
    openingCheckOptions = checkOptions
      ? { openingId: remoteServerUpdateDialogOpeningId, options: checkOptions }
      : undefined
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
  disabled,
  onUpdate
}: {
  entry: RemoteServerUpdateEntry
  disabled: boolean
  onUpdate: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const canUpdate = entry.phase === 'available' || entry.phase === 'failed'
  const help = entryHelp(entry, t)
  return (
    <div className="space-y-2 px-3 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{entry.name}</span>
            <RemoteServerUpdateStatus entry={entry} compact />
          </div>
          <p className="text-xs text-muted-foreground">{versionDescription(entry, t)}</p>
        </div>
        {canUpdate ? (
          <Button type="button" variant="outline" size="xs" onClick={onUpdate} disabled={disabled}>
            {entry.phase === 'failed'
              ? t('auto.components.settings.RemoteServerUpdateDialog.retry', 'Retry')
              : entry.updateAnyway
                ? t('auto.components.settings.managedServers.row.updateAnyway', 'Update anyway')
                : t('auto.components.settings.RemoteServerUpdateDialog.update', 'Update server')}
          </Button>
        ) : null}
      </div>
      {entry.phase === 'downloading' && entry.progress !== null ? (
        <Progress
          value={entry.progress}
          aria-label={t(
            'auto.components.settings.RemoteServerUpdateDialog.downloadProgress',
            '{{value0}} download progress',
            { value0: entry.name }
          )}
        />
      ) : null}
      {entry.phase === 'offline' ? (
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

// Held rows count toward the restart warning but not Update all; both hide when nothing is
// batch-updatable. Update all also needs more than one offered row, as a lone row has its own button.
export function getRemoteServerBatchState(entries: readonly RemoteServerUpdateEntry[]): {
  eligible: RemoteServerUpdateEntry[]
  liveTabCount: number
  liveLeafCount: number
  showUpdateAll: boolean
  showRestartWarning: boolean
} {
  const offered = entries.filter((entry) => entry.phase === 'available' || entry.phase === 'failed')
  const eligible = offered.filter(isRemoteServerBatchUpdatable)
  const liveTabCount = offered.reduce((total, entry) => total + entry.liveTabCount, 0)
  const liveLeafCount = offered.reduce((total, entry) => total + entry.liveLeafCount, 0)
  return {
    eligible,
    liveTabCount,
    liveLeafCount,
    showUpdateAll: offered.length > 1 && eligible.length > 0,
    showRestartWarning: eligible.length > 0 && (liveTabCount > 0 || liveLeafCount > 0)
  }
}

function isUpdateWorkRunning(): boolean {
  const { remoteServerUpdatesChecking, remoteServerUpdatesRunning } = useAppStore.getState()
  return remoteServerUpdatesChecking || remoteServerUpdatesRunning
}

function lockHeightToContent(content: HTMLElement): void {
  content.style.height = ''
  content.style.height = `${content.offsetHeight}px`
}

export function RemoteServerUpdateDialog(): React.JSX.Element {
  const t = useTranslate()
  const open = useAppStoreKey('remoteServerUpdateDialogOpen')
  const setOpen = appStoreActions.setRemoteServerUpdateDialogOpen
  const entryMap = useRemoteServerUpdates()
  const entries = [...entryMap.values()]
  const checking = useAppStoreKey('remoteServerUpdatesChecking')
  const running = useAppStoreKey('remoteServerUpdatesRunning')
  const refresh = appStoreActions.refreshRemoteServerUpdates
  const start = appStoreActions.startRemoteServerUpdates
  const { eligible, liveTabCount, liveLeafCount, showUpdateAll, showRestartWarning } =
    getRemoteServerBatchState(entries)
  const allCurrent =
    entries.length > 0 &&
    !checking &&
    !running &&
    entries.every((entry) => entry.phase === 'current' || entry.phase === 'updated') &&
    !entries.some(isRemoteServerCurrentButOlderThanClient)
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
  // check its own refresh returned, for the current revision. A refresh skipped because another
  // check or update was running is retried once that work ends; a failed one waits for Retry.
  // The opening id is bumped synchronously by the store on every open and close, so a check or
  // failure from an earlier opening never counts for this one, even across a batched reopen.
  const revision = useAppStoreKey('remoteServerUpdatesCheckRevision')
  const openingId = useAppStoreKey('remoteServerUpdateDialogOpeningId')
  const [owned, setOwned] = useState<{ check: RemoteServerUpdateCheck; openingId: number } | null>(
    null
  )
  const [failedIn, setFailedIn] = useState<number | null>(null)
  // The store clears `checking` before this dialog receives the check its refresh returned, so the
  // dialog tracks its own refresh until it settles; otherwise that gap starts another check.
  // A ref, so StrictMode's second run of the opening effect sees it too.
  const refreshingIn = useRef<number | null>(null)
  const refreshFailed = failedIn === openingId
  const currentCheck =
    owned?.openingId === openingId && owned.check.revision === revision ? owned.check : null
  const runRefresh = useCallback((): void => {
    // Skip when the store would skip, so this opening re-checks once the running work ends.
    const startedIn = useAppStore.getState().remoteServerUpdateDialogOpeningId
    if (isUpdateWorkRunning() || refreshingIn.current === startedIn) {
      return
    }
    refreshingIn.current = startedIn
    setFailedIn(null)
    // A check that settles after a close or reopen belongs to an earlier opening and must not
    // replace or fail the current one's.
    const stillCurrent = (): boolean =>
      useAppStore.getState().remoteServerUpdateDialogOpeningId === startedIn
    const options =
      openingCheckOptions?.openingId === startedIn ? openingCheckOptions.options : undefined
    void refresh(options).then(
      (check) => {
        // A check queued ahead while the run code loaded makes the store skip this one: re-check once
        // it ends. Clearing the marker while idle would refresh in a loop.
        if (stillCurrent() && (check || isUpdateWorkRunning())) {
          refreshingIn.current = null
          setOwned(check ? { check, openingId: startedIn } : null)
        }
      },
      () => {
        if (stillCurrent()) {
          refreshingIn.current = null
          setFailedIn(startedIn)
        }
      }
    )
  }, [refresh])
  // Each opening gets its own check, so the opening id is a dependency too.
  const needsCheck = open && currentCheck === null && !refreshFailed && !checking && !running
  useEffect(() => {
    if (needsCheck) {
      runRefresh()
    }
  }, [needsCheck, openingId, runRefresh])
  const updatesBlocked = currentCheck === null || checking || running
  // One server's run must not lock another's; only an opening that never checked with no run
  // to pin against, or a fresh check replacing targets, holds single-server buttons.
  const rowUpdateBlocked = (currentCheck === null && !running) || checking

  // Sized to its rows when it mounts (each opening), then held there so a row that grows scrolls
  // in the list and the footer stays put. Re-measured once when this opening's check settles,
  // since its results bring the restart warning and the Update all footer.
  const contentRef = useRef<HTMLDivElement | null>(null)
  const lockContentHeight = useCallback((content: HTMLDivElement | null): void => {
    contentRef.current = content
    if (content) {
      lockHeightToContent(content)
    }
  }, [])
  const checkSettled = currentCheck !== null || refreshFailed
  useLayoutEffect(() => {
    if (checkSettled && contentRef.current) {
      lockHeightToContent(contentRef.current)
    }
  }, [checkSettled])

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        ref={lockContentHeight}
        className="flex max-h-[min(36rem,calc(100dvh-2rem))] flex-col sm:max-w-2xl"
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

        {showRestartWarning ? (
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

        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.RemoteServerUpdateDialog.backgroundHint',
            'Updates run in the background. Closing or minimizing this window does not interrupt them; reopen it to keep viewing progress.'
          )}
        </p>

        <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto rounded-lg border border-border/50 bg-card/30">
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
                  disabled={rowUpdateBlocked}
                  onUpdate={() => {
                    if (!rowUpdateBlocked) {
                      void start(
                        [entry.environmentId],
                        currentCheck ?? { revision },
                        entry.updateAnyway ? { updateAnyway: true } : undefined
                      )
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
              onClick={runRefresh}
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

        {showUpdateAll ? (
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
