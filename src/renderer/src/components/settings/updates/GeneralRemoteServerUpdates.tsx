import type React from 'react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRemoteServerUpdates } from '@/runtime/hosts/updates/use-remote-server-updates'
import { useTranslate } from '@/i18n/use-translate'
import {
  getUpdateCheckClickOptions,
  getUpdateCheckHint
} from '@/app-shell/updates/update-check-click-options'
import {
  isRemoteServerBatchUpdatable,
  type RemoteServerUpdateEntry
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { RemoteServerUpdateCheck } from '@/store/slices/runtime-host-updates/remote-server-updates'
import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { AboutDisclosureRow } from './AboutDisclosureRow'
import { RemoteServerAboutRow } from './RemoteServerAboutRow'
import { ServerUpdateSummary } from './ServerUpdateSummary'
import { ServerRestartButton } from './ServerRestartButton'
import { getServerRestartQuestion } from './server-restart-copy'
import { getRemoteServerUpdatesSearchEntry } from './updates-search'
import { appStoreActions } from '@/store/actions'
import { cn } from '@/lib/class-names'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '../section-layout/SettingsGroup'

// A row held for terminals is left out of Update all and offers its own Update anyway.
const isEligible = isRemoteServerBatchUpdatable
const isRowUpdatable = (entry: RemoteServerUpdateEntry): boolean =>
  entry.phase === 'available' || entry.phase === 'failed'

type Snapshot =
  | { phase: 'owed' | 'failed' }
  | { phase: 'running'; request: Promise<RemoteServerUpdateCheck | undefined> }
  | { phase: 'ready'; check: RemoteServerUpdateCheck }

/** A bulk label with a short form for the narrow header, where long translations would cover "Servers". */
function narrowable(full: string, short: string): React.ReactNode {
  return full === short ? (
    full
  ) : (
    <>
      <span className="@max-xs/about-row:hidden">{full}</span>
      <span className="hidden @max-xs/about-row:inline">{short}</span>
    </>
  )
}

function isFocusable(element: HTMLElement): boolean {
  return (
    element.isConnected &&
    !(element instanceof HTMLButtonElement && element.disabled) &&
    element.getClientRects().length > 0
  )
}

/** Which button is waiting for its second click, bound to the servers it would restart. */
type Armed = {
  /** One server's id, or null for Update all. */
  serverId: string | null
  key: string
}

export function GeneralRemoteServerUpdates({
  forceVisible = false
}: { forceVisible?: boolean } = {}): React.JSX.Element | null {
  const t = useTranslate()
  const entryMap = useRemoteServerUpdates()
  const entries = [...entryMap.values()]
  const checking = useAppStoreKey('remoteServerUpdatesChecking')
  const running = useAppStoreKey('remoteServerUpdatesRunning')
  const revision = useAppStoreKey('remoteServerUpdatesCheckRevision')
  const refresh = appStoreActions.refreshRemoteServerUpdates
  const start = appStoreActions.startRemoteServerUpdates
  const setDialogOpen = appStoreActions.setRemoteServerUpdateDialogOpen
  const [open, setOpen] = useState(false)
  const [armed, setArmed] = useState<Armed | null>(null)
  const disarm = useCallback((): void => setArmed(null), [])
  const toggleRef = useRef<HTMLButtonElement>(null)
  const bulkActionRef = useRef<HTMLDivElement>(null)
  const actionRef = useRef<HTMLDivElement>(null)
  // The action button that last had keyboard focus; cleared when focus genuinely moves away.
  const lastFocusedAction = useRef<HTMLElement | null>(null)
  const [snapshot, setSnapshot] = useState<Snapshot>({ phase: 'owed' })
  const refreshSnapshot = useCallback(
    (options?: UpdateCheckOptions): void => {
      const request = refresh(options)
      setSnapshot({ phase: 'running', request })
      const settle = (next: Snapshot): void => {
        // Folding or another Check disowns this result, even if it settles during a reopen.
        setSnapshot((current) =>
          current.phase === 'running' && current.request === request ? next : current
        )
      }
      void request.then(
        (check) => settle(check ? { phase: 'ready', check } : { phase: 'owed' }),
        () => settle({ phase: 'failed' })
      )
    },
    [refresh]
  )
  const needsSnapshot = snapshot.phase === 'owed'
  useEffect(() => {
    if (!open || !needsSnapshot || checking || running) {
      return
    }
    const store = useAppStore.getState()
    if (store.remoteServerUpdatesChecking || store.remoteServerUpdatesRunning) {
      return
    }
    refreshSnapshot()
  }, [open, needsSnapshot, checking, running, refreshSnapshot])

  // A modifier-click Check picks a one-off release track; closing the dialog clears it, and so
  // does folding this list or leaving the page, so a later Update all can't inherit it.
  const clearCheckOptions = useCallback((): void => {
    if (!useAppStore.getState().remoteServerUpdateDialogOpen) {
      setDialogOpen(false)
    }
  }, [setDialogOpen])
  useEffect(() => clearCheckOptions, [clearCheckOptions])

  const eligible = entries.filter(isEligible)
  const busy = checking || running
  const authorizedCheck =
    snapshot.phase === 'ready' && snapshot.check.revision === revision ? snapshot.check : null
  const updatesBlocked = busy || !authorizedCheck
  // The compact header has one control. If its check failed or went stale, offer a fresh check.
  const needsRetry =
    eligible.length > 0 &&
    open &&
    !busy &&
    (snapshot.phase === 'failed' || (snapshot.phase === 'ready' && !authorizedCheck))
  const targetsOf = (serverId: string | null): RemoteServerUpdateEntry[] =>
    serverId === null
      ? eligible
      : entries.filter((entry) => isRowUpdatable(entry) && entry.environmentId === serverId)
  const keyOf = (servers: RemoteServerUpdateEntry[]): string =>
    JSON.stringify(
      servers.map(({ environmentId, runtimeId, targetVersion, updateAnyway }) => [
        environmentId,
        runtimeId,
        targetVersion,
        updateAnyway
      ])
    )
  // A refresh changing the server, build or warning invalidates a pending confirmation.
  if (
    armed &&
    (armed.key !== keyOf(targetsOf(armed.serverId)) ||
      running ||
      needsRetry ||
      (armed.serverId !== null && !open))
  ) {
    setArmed(null)
  }

  // The header action changes under focus: buttons are replaced when servers become eligible or
  // updates start, disabled while a check runs, or hidden by the narrow layout. Whenever that
  // strands keyboard focus (on the page, a hidden button or a disabled one), land on Servers.
  const hasEntries = entries.length > 0
  const rescueActionFocus = useCallback((): void => {
    const container = actionRef.current
    if (!container) {
      return
    }
    const active = container.ownerDocument.activeElement
    // Dropped only when the button that had focus can no longer take it (removed, disabled or
    // hidden); a usable button the user blurred to the page must not pull focus back.
    const lastFocused = lastFocusedAction.current
    const dropped =
      lastFocused !== null &&
      !isFocusable(lastFocused) &&
      (!active || active === container.ownerDocument.body)
    const stranded =
      active instanceof HTMLButtonElement &&
      container.contains(active) &&
      (active.disabled || active.getClientRects().length === 0)
    if (dropped || stranded) {
      toggleRef.current?.focus()
    }
    // One pass per loss: a ref that can no longer take focus is spent, rescued or not, so it can't
    // pull focus back on a later commit.
    if (lastFocused !== null && !isFocusable(lastFocused)) {
      lastFocusedAction.current = null
    }
  }, [])
  // No deps: a cheap check after every commit, since any re-render can replace the action.
  useLayoutEffect(rescueActionFocus)
  useEffect(() => {
    const container = actionRef.current
    if (!container) {
      return
    }
    // Container queries hide buttons on resize without a re-render.
    const observer = new ResizeObserver(rescueActionFocus)
    observer.observe(container)
    return () => observer.disconnect()
    // The action mounts only once there are servers to show.
  }, [rescueActionFocus, hasEntries])

  if (entries.length === 0) {
    return null
  }

  const focusServers = (): void => toggleRef.current?.focus()
  const arm = (serverId: string | null): void => {
    setArmed({ serverId, key: keyOf(targetsOf(serverId)) })
  }
  const confirm = (serverId: string | null): void => {
    const targets = targetsOf(serverId)
    const ids = targets.map((entry) => entry.environmentId)
    if (busy || !authorizedCheck || ids.length === 0) {
      return
    }
    // Consent to update past live terminals is per row, never from Update all.
    const updateAnyway = serverId !== null && Boolean(targets[0].updateAnyway)
    setArmed(null)
    // The armed button disappears as soon as its servers become queued.
    focusServers()
    void start(ids, authorizedCheck, updateAnyway ? { updateAnyway: true } : undefined)
  }
  // Opening re-checks on the default track, as the dialog did, so targets and live-session
  // counts are never a stale snapshot from an earlier (possibly modifier) check.
  const setOpenAndRefresh = (next: boolean): void => {
    setOpen(next)
    setSnapshot({ phase: 'owed' })
    if (!next) {
      clearCheckOptions()
    }
  }

  const check = (event: React.MouseEvent<HTMLButtonElement>): void => {
    setOpen(true)
    refreshSnapshot(getUpdateCheckClickOptions(event))
  }
  const checkLabel = t('settings.about.action.checkForUpdates', 'Check for updates')
  const checkAction = (
    <Button
      ref={
        needsRetry
          ? (button) => {
              if (
                button &&
                bulkActionRef.current?.contains(button.ownerDocument.activeElement) &&
                button.getClientRects().length
              ) {
                button.focus()
              }
            }
          : undefined
      }
      type="button"
      variant="outline"
      size="sm"
      className="h-7"
      title={getUpdateCheckHint()}
      disabled={busy}
      onClick={(event) => {
        if (needsRetry) {
          focusServers()
        }
        check(event)
      }}
    >
      {checking ? <Loader2 className="animate-spin" /> : null}
      {t('settings.about.action.check', 'Check')}
    </Button>
  )
  // When only failed servers can act, the header names the same action as their rows.
  const onlyFailed = eligible.length > 0 && eligible.every((entry) => entry.phase === 'failed')
  const allArmed = armed !== null && armed.serverId === null
  // Rows carry their own progress while updates run, so the header drops its control.
  const action = running ? null : eligible.length > 0 ? (
    <div className="flex items-center gap-1">
      {allArmed ? null : (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-sm"
              className="size-7 @max-xs/about-row:hidden"
              aria-label={checkLabel}
              disabled={busy}
              onClick={check}
            >
              {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4} className="max-w-xs">
            {checkLabel}
            <span className="block text-muted-foreground">{getUpdateCheckHint()}</span>
          </TooltipContent>
        </Tooltip>
      )}
      {needsRetry ? <div className="hidden @max-xs/about-row:block">{checkAction}</div> : null}
      <div ref={bulkActionRef} className={needsRetry ? '@max-xs/about-row:hidden' : undefined}>
        <ServerRestartButton
          // One server reads as that server's own action, not "Update all" / "Restart 1?".
          label={
            onlyFailed
              ? eligible.length === 1
                ? t('auto.components.settings.RemoteServerUpdateDialog.retry', 'Retry')
                : narrowable(
                    t('settings.about.servers.retryAll', 'Retry all'),
                    t('settings.about.servers.retryAllNarrow', 'Retry all')
                  )
              : eligible.length === 1
                ? t('settings.about.action.update', 'Update')
                : narrowable(
                    t('settings.about.servers.updateAll', 'Update all'),
                    t('settings.about.servers.updateAllNarrow', 'Update all')
                  )
          }
          restingName={
            eligible.length === 1
              ? onlyFailed
                ? t('settings.about.servers.retryOne', 'Retry {{name}}', { name: eligible[0].name })
                : t('settings.about.servers.updateOne', 'Update {{name}}', {
                    name: eligible[0].name
                  })
              : // The narrow card shows a short form; assistive tech always gets the full action.
                onlyFailed
                ? t('settings.about.servers.retryAll', 'Retry all')
                : t('settings.about.servers.updateAll', 'Update all')
          }
          armedLabel={
            eligible.length === 1
              ? t('settings.about.servers.restartOne', 'Restart?')
              : t('settings.about.servers.restartCount', 'Restart {{count}}?', {
                  count: eligible.length
                })
          }
          question={getServerRestartQuestion(eligible, t)}
          armed={allArmed}
          disabled={open ? updatesBlocked : busy}
          confirmBlocked={updatesBlocked}
          disabledReason={checking ? t('settings.about.status.checking', 'Checking…') : checkLabel}
          onArm={() => {
            arm(null)
            // Arming from the folded header shows what would restart and re-checks it.
            if (!open) {
              setOpenAndRefresh(true)
            }
          }}
          onDisarm={disarm}
          onConfirm={() => confirm(null)}
        />
      </div>
    </div>
  ) : (
    checkAction
  )

  return (
    <SearchableSetting
      title={t(
        'auto.components.settings.GeneralRemoteServerUpdates.fdd271abf0',
        'Remote Orca servers'
      )}
      description={t(
        'auto.components.settings.GeneralRemoteServerUpdates.description',
        'Check and update paired Orca servers from this client.'
      )}
      keywords={getRemoteServerUpdatesSearchEntry().keywords}
      forceVisible={forceVisible}
      className="@container/about-servers"
    >
      <AboutDisclosureRow
        label={t('settings.about.servers.title', 'Servers')}
        toggleRef={toggleRef}
        summary={<ServerUpdateSummary entries={entries} armed={allArmed} />}
        open={open}
        onOpenChange={setOpenAndRefresh}
        control={
          <div
            ref={actionRef}
            // Keeps the header's height when updates hide its button, so the rows below don't jump.
            className="flex min-h-8 items-center"
            onFocus={(event) => {
              lastFocusedAction.current = event.target instanceof HTMLElement ? event.target : null
            }}
            onBlur={(event) => {
              // Focus moving to another control, or a blur from a button that can still take
              // focus, is a real move away. Chromium also blurs a button that was removed,
              // disabled or hidden onto the page; that keeps the ref so focus can land on Servers.
              const movedOutside =
                event.relatedTarget instanceof Node &&
                !actionRef.current?.contains(event.relatedTarget)
              if (
                movedOutside ||
                (event.target instanceof HTMLElement && isFocusable(event.target))
              ) {
                lastFocusedAction.current = null
              }
            }}
          >
            {action}
          </div>
        }
      >
        {/* Past five servers scrolls in the card; reaches 3px past the rows so right-edge focus rings aren't clipped. */}
        <div
          className={cn(
            '-me-[3px] divide-y divide-border overflow-x-hidden overflow-y-auto overscroll-contain pe-[3px] scrollbar-sleek scroll-py-2',
            entries.length > SETTINGS_GROUP_SCROLL_ROW_LIMIT &&
              'max-h-[19rem] scrollbar-sleek-persistent'
          )}
        >
          {open
            ? entries.map((entry) => (
                <RemoteServerAboutRow
                  key={entry.environmentId}
                  entry={entry}
                  armed={armed?.serverId === entry.environmentId}
                  disabled={updatesBlocked}
                  onArm={() => arm(entry.environmentId)}
                  onDisarm={disarm}
                  onConfirm={() => confirm(entry.environmentId)}
                />
              ))
            : null}
        </div>
      </AboutDisclosureRow>
    </SearchableSetting>
  )
}
