import type React from 'react'
import { Loader2 } from 'lucide-react'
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
import {
  getRemoteServerBatchState,
  RemoteServerRestartWarning,
  ServerUpdateRow
} from './remote-server-update-rows'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRemoteServerUpdates } from '@/runtime/hosts/updates/use-remote-server-updates'
import { isRemoteServerCurrentButOlderThanClient } from '../../../../../../shared/remote-runtime/host-updates/remote-server-version-skew'
import type { RemoteServerUpdateCheck } from '@/store/slices/runtime-host-updates/remote-server-updates'
import type { UpdateCheckOptions } from '../../../../../../shared/updater/update-status-types'
import { useTranslate } from '@/i18n/use-translate'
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
  if (!event.defaultPrevented && trigger?.isConnected) {
    event.preventDefault()
    trigger.focus()
  }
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
  const [refreshingIn, setRefreshingIn] = useState<number | null>(null)
  const refreshFailed = failedIn === openingId
  const currentCheck =
    owned?.openingId === openingId && owned.check.revision === revision ? owned.check : null
  const runRefresh = useCallback((): void => {
    const store = useAppStore.getState()
    // Skip when the store would skip: a refresh that returns no check keeps the marker set, so
    // this opening would not re-check once the running check or update ends.
    if (store.remoteServerUpdatesChecking || store.remoteServerUpdatesRunning) {
      return
    }
    const startedIn = store.remoteServerUpdateDialogOpeningId
    setFailedIn(null)
    setRefreshingIn(startedIn)
    // A check that settles after a close or reopen belongs to an earlier opening and must not
    // replace or fail the current one's.
    const stillCurrent = (): boolean =>
      useAppStore.getState().remoteServerUpdateDialogOpeningId === startedIn
    const options =
      openingCheckOptions?.openingId === startedIn ? openingCheckOptions.options : undefined
    void refresh(options).then(
      (check) => {
        // Clearing the marker without a check would re-arm the effect and refresh in a loop.
        if (check && stillCurrent()) {
          setRefreshingIn(null)
          setOwned({ check, openingId: startedIn })
        }
      },
      () => {
        if (stillCurrent()) {
          setRefreshingIn(null)
          setFailedIn(startedIn)
        }
      }
    )
  }, [refresh])
  // Each opening gets its own check, so the opening id is a dependency too.
  const needsCheck =
    open &&
    currentCheck === null &&
    !refreshFailed &&
    refreshingIn !== openingId &&
    !checking &&
    !running
  useEffect(() => {
    if (needsCheck) {
      runRefresh()
    }
  }, [needsCheck, openingId, runRefresh])
  const updatesBlocked = currentCheck === null || checking || running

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
              'Update remote Quibo servers'
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.settings.RemoteServerUpdateDialog.description',
              'Review paired servers and update supported installs from this Quibo client.'
            )}
          </DialogDescription>
        </DialogHeader>

        {showRestartWarning ? (
          <RemoteServerRestartWarning liveTabCount={liveTabCount} liveLeafCount={liveLeafCount} />
        ) : null}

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
                  'No paired Remote Quibo Servers.'
                )
              )}
            </div>
          ) : (
            <div className="divide-y divide-border/50">
              {entries.map((entry) => (
                <ServerUpdateRow
                  key={entry.environmentId}
                  entry={entry}
                  disabled={updatesBlocked}
                  onUpdate={() => {
                    if (currentCheck) {
                      void start(
                        [entry.environmentId],
                        currentCheck,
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

export { getRemoteServerBatchState }
export default RemoteServerUpdateDialog
