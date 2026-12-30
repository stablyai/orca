import { useEffect, useId, useState } from 'react'
import { Globe, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStore } from '@/store'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { readBrowserClientHostId } from '@/runtime/browser/client-hosting/browser-client-host-identity'
import { ensureBrowserClientHostOnRuntimeContact } from '@/runtime/browser/client-hosting/restored-client-hosted-browser-host-attach'
import {
  ReopenBrowserPageOnServerButton,
  reopenOnServerCaveat
} from '../../navigate/reopen-on-server/ReopenBrowserPageOnServerButton'
import { RESTORED_BROWSER_CLIENT_HOST_ID } from '#shared/browser/client-hosting/runtime-browser-placement'
import { runtimeAdvertisesBrowserClientHosting } from '#shared/browser/client-hosting/browser-client-hosting-eligibility'
import { BROWSER_SCREENCAST_RUNTIME_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
import { useAnswersAsTeammateDevice } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import { useViewedTeammateName } from '@/components/bots/people/use-viewed-teammate-name'
import { ClientHostedBrowserHostRowPane } from './client-hosted-browser-host-row-pane'

/** No guest exists here to retry; offer reopening on a capable server when hosting is unavailable or belongs to another desktop. */
export function ClientHostedBrowserUnavailableNotice({
  browserPageId,
  runtimeEnvironmentId,
  worktreeId,
  reopenUrl,
  placementHostClientId,
  onRetry
}: {
  browserPageId: string
  runtimeEnvironmentId: string
  worktreeId: string
  reopenUrl: string
  placementHostClientId: string | null
  onRetry: () => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [retrying, setRetrying] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const detailsId = useId()
  // A teammate's pages stay on their own computer: the host refuses to open one on itself.
  const teammateDevice = useAnswersAsTeammateDevice(runtimeEnvironmentId)
  // Why: a runtime known to have no browser of its own (orcad) cannot take the page back.
  const runtimeHasBrowser = useRuntimeHostStatusSelector(runtimeEnvironmentId, (entry) => {
    const capabilities = entry?.status?.capabilities
    return !capabilities || capabilities.includes(BROWSER_SCREENCAST_RUNTIME_CAPABILITY)
  })
  const runtimeCanHostPage = runtimeHasBrowser && !teammateDevice
  const desktopCanHostPage = useRuntimeHostStatusSelector(runtimeEnvironmentId, (entry) =>
    runtimeAdvertisesBrowserClientHosting(entry?.status?.capabilities)
  )
  // Listed without a status: the server can't be reached, so it can't take the page either.
  const serverUnreachable = useRuntimeHostStatusSelector(
    runtimeEnvironmentId,
    (entry) => entry !== undefined && !entry.status
  )
  const statusListed = useRuntimeHostStatusSelector(runtimeEnvironmentId, Boolean)
  const statusReachable = useRuntimeHostStatusSelector(runtimeEnvironmentId, (entry) =>
    Boolean(entry?.status)
  )
  const ownHostClientId = readBrowserClientHostId()
  const onOtherDesktop = Boolean(
    placementHostClientId && ownHostClientId && placementHostClientId !== ownHostClientId
  )
  // A restored page may be ours: hosting again brings it back, and leaves another desktop's alone.
  const restored = placementHostClientId === RESTORED_BROWSER_CLIENT_HOST_ID
  const mayHostHere = !onOtherDesktop || restored
  // Reclaim on mount (a failed lease reconnect has no later contact edge) and on the host's first reachable status, and when a restarted host restores the page (`restored`); the store reclaims on its later returns.
  useEffect(() => {
    const state = useAppStore.getState()
    if (
      statusReachable &&
      mayHostHere &&
      readRuntimeHostStatusEntry(runtimeEnvironmentId)?.status
    ) {
      void ensureBrowserClientHostOnRuntimeContact(state, runtimeEnvironmentId)
    }
  }, [mayHostHere, restored, runtimeEnvironmentId, statusReachable])
  const teammateName = useViewedTeammateName(worktreeId)
  // A restart replaces every desktop ID. Only this desktop remembers which pages it placed.
  const restoredHandle = useAppStoreEntry(
    'remoteBrowserPageHandlesByPageId',
    restored || placementHostClientId === null ? browserPageId : null,
    (handle) => (handle?.environmentId === runtimeEnvironmentId ? handle : undefined)
  )
  const elsewhere = onOtherDesktop || (teammateDevice && restoredHandle?.restoredFromSession)
  if (elsewhere && !restoredHandle?.placedHere && (teammateName !== null || !runtimeCanHostPage)) {
    return (
      <ClientHostedBrowserHostRowPane
        row={{ url: reopenUrl, hostAbsent: false, hostDeviceName: null }}
        teammate={teammateName === null ? undefined : { name: teammateName }}
      />
    )
  }
  const canRetry =
    mayHostHere &&
    ownHostClientId !== null &&
    (serverUnreachable ||
      (!runtimeCanHostPage && desktopCanHostPage) ||
      (teammateDevice &&
        !statusListed &&
        (placementHostClientId !== null || restoredHandle?.placedHere)))
  // A teammate page can be unavailable even when the host connection is healthy.
  const connectionLost = canRetry && !teammateDevice
  const retry = (): void => {
    setRetrying(true)
    void onRetry().finally(() => setRetrying(false))
  }
  return (
    <div className="absolute inset-0 scrollbar-sleek flex overflow-y-auto p-4 text-center">
      {/* m-auto (not justify-center) keeps a tall block scrollable from the top in short panes.
          Relative so the Details box hangs below without re-centering the block under the pointer. */}
      <div className="relative m-auto flex max-w-sm flex-col items-center">
        <Globe className="size-5 text-muted-foreground" />
        <div className="mt-3 text-balance text-[15px] font-semibold leading-5 text-foreground">
          {connectionLost
            ? t('browser.clientHosted.connectionLostTitle', 'Lost the connection to this page')
            : runtimeCanHostPage
              ? t('browser.clientHosted.runsOnServerTitle', 'This tab runs on your server')
              : t('browser.clientHosted.noBrowserTitle', 'Can’t open this tab here')}
        </div>
        {!teammateDevice && (connectionLost || !runtimeHasBrowser) ? (
          <div className="mt-1 text-[13px] leading-5 text-muted-foreground">
            {connectionLost
              ? t(
                  'browser.clientHosted.connectionLostBody',
                  'Retry when the server is connected again.'
                )
              : t('browser.clientHosted.noBrowserBody', 'This server has no browser.')}
          </div>
        ) : null}
        {canRetry ? (
          <Button size="sm" className="mt-4" disabled={retrying} onClick={retry}>
            {retrying ? <Loader2 className="animate-spin" /> : null}
            {t('browser.loadFailure.retry', 'Retry')}
          </Button>
        ) : null}
        {runtimeCanHostPage && !connectionLost && teammateName === null ? (
          <>
            <div className="mt-1 text-[13px] leading-5 text-muted-foreground">
              {t('browser.clientHosted.runsOnServerBody', 'Open it there to keep going.')}
            </div>
            <ReopenBrowserPageOnServerButton
              className="mt-4"
              variant="default"
              caveatTooltip={false}
              browserPageId={browserPageId}
              environmentId={runtimeEnvironmentId}
              worktreeId={worktreeId}
              reopenUrl={reopenUrl}
            />
            <button
              type="button"
              className="mt-2 min-h-6 cursor-pointer rounded-sm px-2 text-xs leading-5 text-muted-foreground hover:text-foreground aria-expanded:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-expanded={detailsOpen}
              aria-controls={detailsId}
              onClick={() => setDetailsOpen((open) => !open)}
            >
              {t('browser.clientHosted.details', 'Details')}
            </button>
            <div
              id={detailsId}
              hidden={!detailsOpen}
              className="absolute inset-x-0 top-full mt-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-balance text-xs leading-5 text-muted-foreground"
            >
              {reopenOnServerCaveat(t)}
            </div>
          </>
        ) : null}
      </div>
    </div>
  )
}
