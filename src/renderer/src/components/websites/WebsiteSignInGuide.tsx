import { useEffect, useState } from 'react'
import { KeyRound, X } from 'lucide-react'
import { BrowserDataImportDialog } from '@/components/browser-pane/import/BrowserDataImportDialog'
import { useBrowserSignInImportOffer } from '@/components/browser-pane/assemble-chrome/feedback/browser-sign-in-import-offer-state'
import { useBrowserPageCookieImport } from '@/components/browser-pane/assemble-chrome/profile-routing/use-browser-page-cookie-import'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { useTranslate } from '@/i18n/use-translate'
import { browserCookieImportPageSite } from '@/lib/browser/cookies/browser-cookie-import-page-site'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import {
  PINNED_WEBSITES_OWNER_ID,
  parsePinnedWebsiteAddress,
  type PinnedWebsite
} from '#shared/browser/pinned-websites'
import { savePinnedWebsiteChange } from '@/lib/websites/pinned-websites'

/** Shown once per site, until answered: how to be signed in here, by import or on the page itself. */
export function WebsiteSignInGuide({
  site,
  browserPageId
}: {
  site: PinnedWebsite
  browserPageId: string
}): React.JSX.Element {
  const t = useTranslate()
  const [importOpen, setImportOpen] = useState(false)
  const importBlocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.browserCookieImport)
  const offer = useBrowserSignInImportOffer(browserPageId)
  const offersOn = useAppStoreKey(
    'settings',
    (settings) => settings?.browserSuggestSignInImport !== false
  )
  const offered = offersOn && offer !== null
  const { pageRoute, detectedBrowsers, detectedBrowsersLoaded, fetchDetectedBrowsers } =
    useBrowserPageCookieImport(PINNED_WEBSITES_OWNER_ID)
  const address = parsePinnedWebsiteAddress(site.url)
  const local = address.kind === 'ok' && address.local
  const unanswered = !site.signInGuideSeen && !local
  const answer = (): void => savePinnedWebsiteChange(site.id, { signInGuideSeen: true })

  // The browser's own offer names the exact browser that has this login, so it replaces the guide for good.
  useEffect(() => {
    if (offered && unanswered) {
      savePinnedWebsiteChange(site.id, { signInGuideSeen: true })
    }
  }, [offered, site.id, unanswered])

  return (
    <>
      <Collapse open={unanswered && !offered}>
        <div
          role="region"
          aria-label={t('websites.signIn.label', 'Sign-in help')}
          className="flex min-h-11 items-center gap-2.5 border-b border-border/60 bg-background py-1.5 pr-2 pl-3 text-[13px]"
        >
          <KeyRound className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <p className="min-w-0 flex-1 leading-[18px]">
            <span className="font-medium">
              {t('websites.signIn.title', 'Stay signed in to {{name}}.', {
                name: site.name
              })}
            </span>{' '}
            <span className="text-muted-foreground">
              {importBlocked
                ? t('websites.signIn.onPage', 'Sign in once on the page below.')
                : t(
                    'websites.signIn.either',
                    'Sign in once below, or import your login from another browser.'
                  )}
            </span>
          </p>
          {importBlocked ? null : (
            <Button
              type="button"
              size="xs-notice"
              className="shrink-0"
              onClick={() => setImportOpen(true)}
            >
              {t('websites.signIn.import', 'Import login…')}
            </Button>
          )}
          <Button
            type="button"
            size="icon-xs"
            variant="muted-field-icon"
            className="shrink-0"
            aria-label={t('websites.signIn.dismiss', 'Hide sign-in help')}
            onClick={answer}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </Collapse>
      <BrowserDataImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        profileId={site.profileId ?? 'default'}
        detectedBrowsers={detectedBrowsers}
        detectedBrowsersLoaded={detectedBrowsersLoaded}
        onFetchDetectedBrowsers={fetchDetectedBrowsers}
        pageRoute={pageRoute}
        readPageSite={() => browserCookieImportPageSite(site.url)}
        onCompleted={answer}
      />
    </>
  )
}
