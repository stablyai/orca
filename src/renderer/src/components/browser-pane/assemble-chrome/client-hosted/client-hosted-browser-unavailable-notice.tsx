import { useEffect, useId, useState } from 'react'
import { Globe } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useClientOnlyBrowserPlacement } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import { useTranslate } from '@/i18n/use-translate'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStore } from '@/store'
import { readBrowserClientHostId } from '@/runtime/browser/client-hosting/browser-client-host-identity'
import { ensureBrowserClientHostOnRuntimeContact } from '@/runtime/browser/client-hosting/restored-client-hosted-browser-host-attach'
import {
  ReopenBrowserPageOnServerButton,
  reopenOnServerCaveat
} from '../../navigate/reopen-on-server/ReopenBrowserPageOnServerButton'
import { BROWSER_SCREENCAST_RUNTIME_CAPABILITY } from '../../../../../../shared/browser/runtime/browser-runtime-capabilities'
import { useViewedTeammateName } from '@/components/bots/people/use-viewed-teammate-name'
import { ClientHostedBrowserHostRowPane } from './client-hosted-browser-host-row-pane'

/** Reclaim a missing guest here or offer a new server page when the caller can create one. */
export function ClientHostedBrowserUnavailableNotice({
  browserPageId,
  runtimeEnvironmentId,
  worktreeId,
  reopenUrl,
  placementHostClientId
}: {
  browserPageId: string
  runtimeEnvironmentId: string
  worktreeId: string
  reopenUrl: string
  placementHostClientId: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const detailsId = useId()
  // An unprobed host can still offer server placement, but has no contact to reclaim yet.
  const hostBrowser = useRuntimeHostStatusSelector(runtimeEnvironmentId, (entry) => {
    if (!entry) {
      return 'unprobed'
    }
    const capabilities = entry.status?.capabilities
    return !capabilities || capabilities.includes(BROWSER_SCREENCAST_RUNTIME_CAPABILITY)
      ? 'available'
      : 'browserless'
  })
  const statusListed = hostBrowser !== 'unprobed'
  const clientOnly = useClientOnlyBrowserPlacement(runtimeEnvironmentId)
  const runtimeCanHostPage = !clientOnly && hostBrowser !== 'browserless'
  const ownHostClientId = readBrowserClientHostId()
  const onOtherDesktop = Boolean(
    placementHostClientId && ownHostClientId && placementHostClientId !== ownHostClientId
  )
  // A view's first status can arrive after mount. Subsequent offline-to-online transitions
  // on paired hosts already reclaim through the runtime status store.
  useEffect(() => {
    if (
      statusListed &&
      !onOtherDesktop &&
      readRuntimeHostStatusEntry(runtimeEnvironmentId)?.status
    ) {
      void ensureBrowserClientHostOnRuntimeContact(useAppStore.getState(), runtimeEnvironmentId)
    }
  }, [onOtherDesktop, runtimeEnvironmentId, statusListed])
  const teammateName = useViewedTeammateName(worktreeId)
  // The page lives on another computer (a viewed teammate's, or ours behind a browserless server); say so.
  if (onOtherDesktop && (teammateName !== null || !runtimeCanHostPage)) {
    return (
      <ClientHostedBrowserHostRowPane
        row={{ url: reopenUrl, hostAbsent: false, hostDeviceName: null }}
        teammate={teammateName === null ? undefined : { name: teammateName }}
      />
    )
  }
  return (
    <div className="absolute inset-0 scrollbar-sleek flex overflow-y-auto p-4 text-center">
      {/* m-auto (not justify-center) keeps a tall block scrollable from the top in short panes.
          Relative so the Details box hangs below without re-centering the block under the pointer. */}
      <div className="relative m-auto flex max-w-sm flex-col items-center">
        <Globe className="size-5 text-muted-foreground" />
        <div className="mt-3 text-balance text-[15px] font-semibold leading-5 text-foreground">
          {runtimeCanHostPage
            ? t('browser.clientHosted.runsOnServerTitle', 'This tab runs on your server')
            : t('browser.clientHosted.noBrowserTitle', 'Can’t open this tab here')}
        </div>
        {clientOnly ? (
          <RetryBrowserHost environmentId={runtimeEnvironmentId} />
        ) : !runtimeCanHostPage ? (
          <div className="mt-1 text-[13px] leading-5 text-muted-foreground">
            {t('browser.clientHosted.noBrowserBody', 'This server has no browser.')}
          </div>
        ) : null}
        {runtimeCanHostPage && teammateName === null ? (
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

function RetryBrowserHost({ environmentId }: { environmentId: string }): React.JSX.Element {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  return (
    <Button
      className="mt-4"
      size="sm"
      disabled={pending}
      aria-busy={pending}
      onClick={() => {
        setPending(true)
        void ensureBrowserClientHostOnRuntimeContact(
          useAppStore.getState(),
          environmentId,
          'client'
        ).finally(() => setPending(false))
      }}
    >
      {t('common.retry', 'Retry')}
    </Button>
  )
}
