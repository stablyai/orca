import { type RefObject, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Collapse } from '@/components/ui/collapse'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { browserCookieImportFailureText } from '@/lib/browser/cookies/browser-cookie-import-error-copy'
import { emitBrowserCookieImportToast } from '@/lib/browser/cookies/browser-cookie-import-toast'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { BrowserSignInImportOffer } from '../../../../../../shared/browser/cookies/browser-sign-in-import-offer'
import type { BrowserCookieImportSummary } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { useBrowserAgentDrivesAnyPage } from '@/lib/browser/agent-activity/browser-agent-activity-state'
import { useBrowserPageCookieImport } from '../profile-routing/use-browser-page-cookie-import'
import {
  BrowserSignInImportBanner,
  shortBrowserLabel,
  type BrowserSignInImportBannerPhase
} from './BrowserSignInImportBanner'
import {
  clearBrowserSignInImportOffer,
  runBrowserSignInImport,
  useBrowserSignInImportOffer
} from './browser-sign-in-import-offer-state'
import { appStoreActions } from '@/store/actions'

// Under this an import reads as instant; past it the button shows it's working.
const SPINNER_DELAY_MS = 200

export type BrowserSignInImportDone = {
  site: string
  browserLabel: string
  summary: BrowserCookieImportSummary
}

type BannerProps = {
  browserPageId: string
  worktreeId: string
  /** The page's browser profile; null is the default profile. */
  profileId: string | null
  /** Set on a paired server's page this desktop hosts. */
  clientHostEnvironmentId?: string | null
  onReloadPage: () => void
  /** Shows the result on the page; without it a toast does. */
  onImported?: (done: BrowserSignInImportDone) => void
}

export function BrowserPageSignInImportBanner(props: BannerProps): React.JSX.Element {
  const offer = useBrowserSignInImportOffer(props.browserPageId)
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.browserSuggestSignInImport !== false
  )
  const hostMountedRef = useMountedRef()
  const visible = Boolean(offer && enabled)
  const [lastOffer, setLastOffer] = useState<BrowserSignInImportOffer | null>(offer)
  if (visible && offer && offer !== lastOffer) {
    setLastOffer(offer)
  }
  const displayedOffer = visible ? offer : lastOffer
  // Keyed so a new offer starts from its own phase.
  return (
    <Collapse open={visible}>
      {displayedOffer ? (
        <SignInImportOfferBanner
          key={displayedOffer.offerId}
          offer={displayedOffer}
          hostMountedRef={hostMountedRef}
          {...props}
        />
      ) : null}
    </Collapse>
  )
}

function SignInImportOfferBanner({
  offer,
  hostMountedRef,
  browserPageId,
  worktreeId,
  profileId,
  clientHostEnvironmentId = null,
  onReloadPage,
  onImported
}: BannerProps & {
  offer: BrowserSignInImportOffer
  hostMountedRef: RefObject<boolean>
}): React.JSX.Element | null {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const [phase, setPhase] = useState<BrowserSignInImportBannerPhase>({ kind: 'offer' })
  const pageIds = useMemo(() => [browserPageId], [browserPageId])
  const agentDriving = useBrowserAgentDrivesAnyPage(pageIds)
  const { pageRoute } = useBrowserPageCookieImport(
    worktreeId,
    clientHostEnvironmentId ? { environmentId: clientHostEnvironmentId, browserPageId } : null
  )
  const importCookiesFromBrowser = appStoreActions.importCookiesFromBrowser
  const { site, source } = offer

  const respond = (action: 'not-now' | 'never' | 'imported'): Promise<boolean> =>
    window.api.browser
      .respondSignInImportOffer({ browserPageId, offerId: offer.offerId, action })
      .catch(() => false)

  const dismiss = (action: 'not-now' | 'never'): void => {
    clearBrowserSignInImportOffer(browserPageId, offer.offerId)
    void respond(action)
  }

  const runImport = async (): Promise<void> => {
    setPhase({ kind: 'importing', showSpinner: false })
    const spinnerTimer = setTimeout(() => {
      if (mountedRef.current) {
        setPhase((current) =>
          current.kind === 'importing' ? { kind: 'importing', showSpinner: true } : current
        )
      }
    }, SPINNER_DELAY_MS)
    const result = await runBrowserSignInImport(
      () =>
        importCookiesFromBrowser(
          profileId ?? 'default',
          source.browserFamily,
          source.profileDirectory,
          pageRoute,
          [site]
        ),
      pageRoute?.kind !== 'ssh'
    ).finally(() => clearTimeout(spinnerTimer))
    if (!result.ok) {
      if (mountedRef.current) {
        setPhase({ kind: 'failed', reason: browserCookieImportFailureText(result) })
      } else {
        // The page moved on mid-import; the failure still needs saying.
        toast.error(browserCookieImportFailureText(result))
      }
      return
    }
    // Main must hear this before the reload ends the offer, or the site would be offered again.
    // False means the page moved on during the import, so there is nothing of ours to reload.
    const confirmed = await respond('imported')
    if (confirmed) {
      clearBrowserSignInImportOffer(browserPageId, offer.offerId)
      onReloadPage()
    }
    const done = { site, browserLabel: source.browserLabel, summary: result.summary }
    const hasWarning =
      Boolean(result.summary.warning) || (result.summary.partitionSkippedCookies ?? 0) > 0
    if (confirmed && onImported && hostMountedRef.current && !hasWarning) {
      onImported(done)
      return
    }
    emitBrowserCookieImportToast(
      result.summary,
      t('browser.signInImport.imported', 'Imported {{count}} {{site}} cookies from {{browser}}', {
        count: result.summary.importedCookies,
        site,
        browser: shortBrowserLabel(source.browserLabel),
        defaultValue_one: 'Imported {{count}} {{site}} cookie from {{browser}}'
      }),
      result
    )
  }

  if (agentDriving && phase.kind !== 'importing') {
    return null
  }

  return (
    <BrowserSignInImportBanner
      offer={offer}
      phase={phase}
      onImport={() => void runImport()}
      onNever={() => dismiss('never')}
      onDismiss={() => dismiss('not-now')}
    />
  )
}
