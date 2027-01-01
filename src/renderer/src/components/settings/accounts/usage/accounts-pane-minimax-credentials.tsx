import { useRequiredField } from '@/components/ui/field-error'
import { HelpCircle, Loader2, Lock, LockOpen } from 'lucide-react'
import { useNow } from '../../../../lib/window-activity/use-now'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '../../../ui/popover'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { getAccountsMiniMaxRowKeywords } from '../accounts-minimax-search'
import { UnsealedCredentialNotice } from '../../../provider-accounts/UnsealedCredentialNotice'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { MiniMaxCredentialsModel } from './use-minimax-credentials'
import {
  usageCredentialSealedElsewhere,
  usageCredentialUnreadableNotice,
  type UsageCredentialHost
} from './usage-credential-host'

/** Name the storage host because its poller sends the key. */
export function miniMaxStorageHelp(
  host: UsageCredentialHost,
  hostNamed: boolean,
  t: Translate = translate
): string {
  if (host.label === null) {
    return t(
      'auto.components.settings.AccountsPane.selectedEndpointStorage',
      'Stored locally and sent to the selected MiniMax endpoint for usage refreshes.'
    )
  }
  return !hostNamed
    ? t(
        'auto.components.settings.usageCredentialHost.miniMaxStorageNoName',
        'Stored on the remote server and sent from there to the selected MiniMax endpoint for usage refreshes.'
      )
    : t(
        'auto.components.settings.usageCredentialHost.miniMaxStorage',
        'Stored on {{host}} and sent from there to the selected MiniMax endpoint for usage refreshes.',
        { host: host.label }
      )
}

function formatMiniMaxRelativeRefresh(
  updatedAt: number,
  now: number,
  t: Translate = translate,
  intlLocale?: string
): string {
  const diffMs = Math.max(0, now - updatedAt)
  if (diffMs < 60_000) {
    return t('auto.components.settings.AccountsPane.3a30aaf526', 'just now')
  }
  return formatUiRelativeTime(-diffMs, intlLocale)
}

function MiniMaxCookieHelpPopover({
  consoleUrl,
  host,
  hostNamed
}: {
  consoleUrl: string
  host: UsageCredentialHost
  hostNamed: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const steps = [
    t(
      'auto.components.settings.AccountsPane.openSelectedConsole',
      'Open {{url}} in your browser and sign in.',
      { url: consoleUrl }
    ),
    t('auto.components.settings.AccountsPane.24560fe830', 'Open DevTools.'),
    t(
      'auto.components.settings.AccountsPane.4cab0fa42d',
      'Go to the Network tab and enable Preserve log.'
    ),
    t('auto.components.settings.AccountsPane.bee4e63e1c', 'Reload the page.'),
    t(
      'auto.components.settings.AccountsPane.87f814af6f',
      'Filter for remains and select the coding_plan/remains or token_plan/remains_percent request.'
    ),
    t(
      'auto.components.settings.AccountsPane.435df0ee51',
      'Under Request Headers, copy the Cookie value.'
    ),
    t('auto.components.settings.AccountsPane.7492fb3bba', 'Paste it here and click Save.')
  ]
  return (
    <div className="space-y-3 p-3 text-xs">
      <div className="space-y-1">
        <p className="font-medium">
          {t('auto.components.settings.AccountsPane.9fec52de4b', 'How to copy the cookie')}
        </p>
        <p className="text-muted-foreground">
          {host.label === null
            ? t(
                'auto.components.settings.AccountsPane.cookieSelectedEndpoint',
                'Stored locally and sent to the selected MiniMax endpoint for usage refreshes.'
              )
            : miniMaxStorageHelp(host, hostNamed, t)}
        </p>
      </div>
      <ol className="list-decimal space-y-1 pl-4 text-muted-foreground">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
    </div>
  )
}

export function MiniMaxCredentials({
  credentials,
  host,
  hostNamed,
  miniMaxRateLimits,
  consoleUrl
}: {
  credentials: MiniMaxCredentialsModel
  host: UsageCredentialHost
  hostNamed: boolean
  miniMaxRateLimits: ProviderRateLimits | null
  consoleUrl: string
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const {
    editable,
    sessionCookieSupported,
    miniMaxCookieUnreadable,
    miniMaxApiKeyUnreadable,
    miniMaxCookieDraft,
    setMiniMaxCookieDraft,
    miniMaxConfigured,
    miniMaxCookieProtection,
    miniMaxCredentialBusy,
    saveMiniMaxCookie,
    clearMiniMaxCookie,
    miniMaxApiKeyDraft,
    setMiniMaxApiKeyDraft,
    miniMaxApiKeyConfigured,
    miniMaxApiKeyProtection,
    saveMiniMaxApiKey,
    clearMiniMaxApiKey
  } = credentials
  const miniMaxCookieField = useRequiredField(miniMaxCookieDraft)
  const miniMaxApiKeyField = useRequiredField(miniMaxApiKeyDraft)
  const now = useNow(60_000)
  const cookieNotice = usageCredentialUnreadableNotice(host, miniMaxCookieUnreadable, t, hostNamed)
  const apiKeyNotice = usageCredentialUnreadableNotice(host, miniMaxApiKeyUnreadable, t, hostNamed)
  const cookieEditable =
    editable &&
    sessionCookieSupported &&
    !usageCredentialSealedElsewhere(host, miniMaxCookieUnreadable)
  // Why Forget stays open: deleting a file nobody on that host can read loses nothing.
  const apiKeyLocked = miniMaxCredentialBusy || !editable
  const apiKeyReplaceLocked =
    apiKeyLocked || usageCredentialSealedElsewhere(host, miniMaxApiKeyUnreadable)
  return (
    <>
      <SearchableSetting
        title={t('auto.components.settings.AccountsPane.4d41177f74', 'MiniMax session cookie')}
        description={t(
          'auto.components.settings.AccountsPane.33bba5ad83',
          'Paste your MiniMax session cookie for local rate-limit fetching.'
        )}
        keywords={getAccountsMiniMaxRowKeywords().cookie}
        className="space-y-2 py-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Label htmlFor="minimax-cookie">
              {t('auto.components.settings.AccountsPane.4d41177f74', 'MiniMax session cookie')}
            </Label>
            <Badge
              variant={miniMaxConfigured ? 'secondary' : 'outline'}
              className="h-5 gap-1 rounded-full px-2 text-[10px] font-medium text-muted-foreground"
            >
              {miniMaxConfigured ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
              {miniMaxConfigured
                ? t('auto.components.settings.AccountsPane.73ea15f24b', 'Saved')
                : t('auto.components.settings.AccountsPane.23afe8f226', 'Not saved')}
            </Badge>
          </div>
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="xs"
                className="h-6 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
              >
                <HelpCircle className="size-3" />
                {t('auto.components.settings.AccountsPane.43d7a45b97', 'How to copy')}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" side="bottom" sideOffset={6} className="w-80 p-0">
              <MiniMaxCookieHelpPopover consoleUrl={consoleUrl} host={host} hostNamed={hostNamed} />
            </PopoverContent>
          </Popover>
        </div>
        <UnsealedCredentialNotice
          protection={miniMaxCookieProtection}
          credentialName={t(
            'auto.components.settings.AccountsPane.4d41177f74',
            'MiniMax session cookie'
          )}
        />
        {cookieNotice ? <p className="text-xs text-muted-foreground">{cookieNotice}</p> : null}
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (miniMaxCookieField.validate()) {
              void saveMiniMaxCookie()
            }
          }}
        >
          <Input
            id="minimax-cookie"
            type="password"
            autoComplete="off"
            disabled={miniMaxCredentialBusy || !cookieEditable}
            {...miniMaxCookieField.props}
            value={miniMaxCookieDraft}
            onChange={(e) => {
              credentials.cookieSaved.clear()
              setMiniMaxCookieDraft(e.target.value)
            }}
            placeholder={t(
              'auto.components.settings.AccountsPane.b8a4f21c3e',
              'Paste the Cookie header from DevTools'
            )}
            spellCheck={false}
            className="flex-1 text-xs"
          />
          <Button
            type="submit"
            size="xs"
            disabled={miniMaxCredentialBusy || !cookieEditable}
            className="h-7 shrink-0 text-xs"
          >
            {miniMaxCredentialBusy ? <Loader2 className="size-3 animate-spin" /> : null}
            {miniMaxConfigured
              ? t('auto.components.settings.AccountsPane.f38b9cc4bd', 'Replace')
              : t('auto.components.settings.AccountsPane.590a3130f9', 'Save')}
          </Button>
          {miniMaxConfigured ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => void clearMiniMaxCookie()}
              disabled={miniMaxCredentialBusy || !editable}
              className="h-7 shrink-0 text-xs text-muted-foreground hover:text-foreground"
            >
              {t('auto.components.settings.AccountsPane.316ca4e610', 'Forget cookie')}
            </Button>
          ) : null}
        </form>
        {miniMaxCookieField.hint}
        {credentials.cookieSaved.statusRegion}
        {editable && !sessionCookieSupported ? (
          <p className="text-xs text-muted-foreground">
            {host.label === null
              ? t(
                  'auto.components.settings.usageCredentialHost.cookieNeedsDesktopLocal',
                  'Session cookies can only be sent from the Orca desktop app. Save an API key instead.'
                )
              : hostNamed
                ? t(
                    'auto.components.settings.usageCredentialHost.cookieNeedsDesktop',
                    '{{host}} has no Orca desktop app to send a session cookie from. Save an API key instead.',
                    { host: host.label }
                  )
                : t(
                    'auto.components.settings.usageCredentialHost.cookieNeedsDesktopNoName',
                    'The remote server has no Orca desktop app to send a session cookie from. Save an API key instead.'
                  )}
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.AccountsPane.copySelectedConsoleCookie',
            'Open the selected console, sign in, then copy the Cookie request header from DevTools (Network → any remains request → Cookie).'
          )}
        </p>
        {miniMaxConfigured &&
        miniMaxRateLimits?.status === 'ok' &&
        miniMaxRateLimits.error === null ? (
          <p className="text-xs text-muted-foreground">
            {t('auto.components.settings.AccountsPane.53f7b8c7a2', 'Last refresh: {{value0}}', {
              value0: formatMiniMaxRelativeRefresh(miniMaxRateLimits.updatedAt, now, t, intlLocale)
            })}
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.AccountsPane.31d24a4e87',
            'Cookie expires when you sign out in the browser.'
          )}
        </p>
      </SearchableSetting>

      <SearchableSetting
        title={t('auto.components.settings.AccountsPane.83b6a1f7c4', 'MiniMax API key')}
        description={
          host.label === null
            ? t(
                'auto.components.settings.AccountsPane.apiKeySelectedEndpoint',
                'Paste the API key from your MiniMax console → API keys. Stored locally and sent to the selected MiniMax endpoint for usage refreshes. The API key takes priority over the cookie.'
              )
            : !hostNamed
              ? t(
                  'auto.components.settings.usageCredentialHost.miniMaxApiKeyDescriptionNoName',
                  'Paste the API key from your MiniMax console → API keys. Stored on the remote server and sent from there to the selected MiniMax endpoint for usage refreshes. The API key takes priority over the cookie.'
                )
              : t(
                  'auto.components.settings.usageCredentialHost.miniMaxApiKeyDescription',
                  'Paste the API key from your MiniMax console → API keys. Stored on {{host}} and sent from there to the selected MiniMax endpoint for usage refreshes. The API key takes priority over the cookie.',
                  { host: host.label }
                )
        }
        keywords={getAccountsMiniMaxRowKeywords().apiKey}
        className="space-y-2 py-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Label htmlFor="minimax-api-key">
              {t('auto.components.settings.AccountsPane.83b6a1f7c4', 'MiniMax API key')}
            </Label>
            <Badge
              variant={miniMaxApiKeyConfigured ? 'secondary' : 'outline'}
              className="h-5 gap-1 rounded-full px-2 text-[10px] font-medium text-muted-foreground"
            >
              {miniMaxApiKeyConfigured ? (
                <Lock className="size-3" />
              ) : (
                <LockOpen className="size-3" />
              )}
              {miniMaxApiKeyConfigured
                ? t('auto.components.settings.AccountsPane.73ea15f24b', 'Saved')
                : t('auto.components.settings.AccountsPane.23afe8f226', 'Not saved')}
            </Badge>
          </div>
        </div>
        <UnsealedCredentialNotice
          protection={miniMaxApiKeyProtection}
          credentialName={t('auto.components.settings.AccountsPane.83b6a1f7c4', 'MiniMax API key')}
        />
        {apiKeyNotice ? <p className="text-xs text-muted-foreground">{apiKeyNotice}</p> : null}
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (miniMaxApiKeyField.validate()) {
              void saveMiniMaxApiKey()
            }
          }}
        >
          <Input
            id="minimax-api-key"
            type="password"
            autoComplete="off"
            disabled={apiKeyReplaceLocked}
            {...miniMaxApiKeyField.props}
            value={miniMaxApiKeyDraft}
            onChange={(e) => {
              credentials.apiKeySaved.clear()
              setMiniMaxApiKeyDraft(e.target.value)
            }}
            placeholder={t(
              'auto.components.settings.AccountsPane.4f2c8a7e1b',
              'Paste your MiniMax API key'
            )}
            spellCheck={false}
            className="flex-1 text-xs"
          />
          <Button
            type="submit"
            size="xs"
            disabled={apiKeyReplaceLocked}
            className="h-7 shrink-0 text-xs"
          >
            {miniMaxCredentialBusy ? <Loader2 className="size-3 animate-spin" /> : null}
            {miniMaxApiKeyConfigured
              ? t('auto.components.settings.AccountsPane.f38b9cc4bd', 'Replace')
              : t('auto.components.settings.AccountsPane.590a3130f9', 'Save')}
          </Button>
          {miniMaxApiKeyConfigured ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => void clearMiniMaxApiKey()}
              disabled={apiKeyLocked}
              className="h-7 shrink-0 text-xs text-muted-foreground hover:text-foreground"
            >
              {t('auto.components.settings.AccountsPane.a7b1e3c5d2', 'Forget key')}
            </Button>
          ) : null}
        </form>
        {miniMaxApiKeyField.hint}
        {credentials.apiKeySaved.statusRegion}
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.AccountsPane.apiKeyInstructions',
            'Copy the key from MiniMax → API keys. It overrides the cookie until you select Forget key.'
          )}
        </p>
      </SearchableSetting>
    </>
  )
}
