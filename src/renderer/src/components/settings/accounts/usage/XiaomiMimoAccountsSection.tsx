import { useRequiredField } from '@/components/ui/field-error'
import { useNow } from '@/lib/window-activity/use-now'
import { ExternalLink, Loader2, Lock, LockOpen, ShieldCheck } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '../../../ui/popover'
import { HelpCircle } from 'lucide-react'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { AccountProvider } from '../account-provider'
import { UnsealedCredentialNotice } from '../../../provider-accounts/UnsealedCredentialNotice'
import { XiaomiMimoIcon } from '../../../status-bar/accounts/xiaomi-mimo-icon'
import {
  getAccountsXiaomiMimoRowKeywords,
  XIAOMI_MIMO_ACCOUNTS_SECTION_ID
} from '../xiaomi-mimo-accounts-search'
import { useXiaomiMimoCredentials } from './use-xiaomi-mimo-credentials'
import {
  usageCredentialAccessNotice,
  usageCredentialSealedElsewhere,
  usageCredentialStoredLabel,
  usageCredentialUnreadableNotice,
  type UsageCredentialHost
} from './usage-credential-host'

const XIAOMI_MIMO_USAGE_URL = 'https://mimo.mi.com/platform/usage'

export function XiaomiMimoAccountsSection({
  host,
  hostNamed,
  xiaomiMimoRateLimits
}: {
  host: UsageCredentialHost
  /** False when host.label is the generic remote fallback, which cannot fill a {{host}} slot. */
  hostNamed: boolean
  xiaomiMimoRateLimits: ProviderRateLimits | null
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const credentials = useXiaomiMimoCredentials(xiaomiMimoRateLimits?.updatedAt, host.owner)
  const {
    access,
    cookieConfigured,
    cookieProtection,
    cookieUnreadable,
    sessionCookieSupported,
    cookieDraft,
    setCookieDraft,
    credentialBusy,
    saved,
    saveCookie,
    clearCookie
  } = credentials
  const cookieField = useRequiredField(cookieDraft)
  const now = useNow(60_000)
  const accessNotice = usageCredentialAccessNotice(host, access, t, hostNamed)
  const unreadableNotice = usageCredentialUnreadableNotice(host, cookieUnreadable, t, hostNamed)
  const editable = access === 'ready'
  const cookieEditable =
    editable && sessionCookieSupported && !usageCredentialSealedElsewhere(host, cookieUnreadable)

  return (
    <AccountProvider
      id={XIAOMI_MIMO_ACCOUNTS_SECTION_ID}
      usageOnly
      name="MiMo Token Plan"
      limits={xiaomiMimoRateLimits}
      configured={cookieConfigured}
      title={
        <span className="flex items-center gap-2">
          <XiaomiMimoIcon size={16} />
          {t('accounts.xiaomiMimo.title', 'MiMo Token Plan')}
        </span>
      }
      description={t(
        'accounts.xiaomiMimo.description',
        'Track your MiMo Token Plan usage in the status bar.'
      )}
      action={
        <a
          href={XIAOMI_MIMO_USAGE_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {t('accounts.xiaomiMimo.openConsole', 'Open MiMo console')}
          <ExternalLink className="size-3" />
        </a>
      }
    >
      <div className="flex items-start gap-3 py-3">
        <ShieldCheck
          className={cn(
            'mt-0.5 size-4 shrink-0',
            cookieConfigured ? 'text-foreground' : 'text-muted-foreground'
          )}
        />
        <div className="space-y-0.5">
          {accessNotice ? (
            <p className="text-xs font-medium">{accessNotice}</p>
          ) : (
            <p className="text-xs font-medium">
              {cookieConfigured
                ? usageCredentialStoredLabel(host, t, hostNamed)
                : t('accounts.xiaomiMimo.notConfigured', 'Session cookie not saved')}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {host.label === null
              ? t(
                  'accounts.xiaomiMimo.storageLocal',
                  'Stored locally and sent to the MiMo platform for usage refreshes.'
                )
              : !hostNamed
                ? t(
                    'accounts.xiaomiMimo.storageRemoteNoName',
                    'Stored on the remote server and sent from there to the MiMo platform for usage refreshes.'
                  )
                : t(
                    'accounts.xiaomiMimo.storageRemote',
                    'Stored on {{host}} and sent from there to the MiMo platform for usage refreshes.',
                    { host: host.label }
                  )}
          </p>
        </div>
      </div>

      <SearchableSetting
        title={t('accounts.xiaomiMimo.cookieTitle', 'MiMo session cookie')}
        description={t(
          'accounts.xiaomiMimo.cookieDescription',
          'Paste your MiMo session cookie for local rate-limit fetching.'
        )}
        keywords={getAccountsXiaomiMimoRowKeywords().cookie}
        className="space-y-2 py-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Label htmlFor="xiaomi-mimo-cookie">
              {t('accounts.xiaomiMimo.cookieTitle', 'MiMo session cookie')}
            </Label>
            <Badge
              variant={cookieConfigured ? 'secondary' : 'outline'}
              className="h-5 gap-1 rounded-full px-2 text-[10px] font-medium text-muted-foreground"
            >
              {cookieConfigured ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
              {cookieConfigured
                ? t('accounts.xiaomiMimo.saved', 'Saved')
                : t('accounts.xiaomiMimo.notSaved', 'Not saved')}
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
                {t('accounts.xiaomiMimo.howToCopy', 'How to copy')}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" side="bottom" sideOffset={6} className="w-80 p-0">
              <div className="space-y-3 p-3 text-xs">
                <p className="font-medium">
                  {t('accounts.xiaomiMimo.howToCopyTitle', 'How to copy the cookie')}
                </p>
                <ol className="list-decimal space-y-1 pl-4 text-muted-foreground">
                  <li>
                    {t(
                      'accounts.xiaomiMimo.stepOpenConsole',
                      'Open {{url}} in your browser and sign in.',
                      { url: XIAOMI_MIMO_USAGE_URL }
                    )}
                  </li>
                  <li>{t('accounts.xiaomiMimo.stepOpenDevTools', 'Open DevTools.')}</li>
                  <li>
                    {t(
                      'accounts.xiaomiMimo.stepNetworkTab',
                      'Go to the Network tab and reload the page.'
                    )}
                  </li>
                  <li>
                    {t(
                      'accounts.xiaomiMimo.stepFindRequest',
                      'Select a request to tokenPlan/usage.'
                    )}
                  </li>
                  <li>
                    {t(
                      'accounts.xiaomiMimo.stepCopyCookie',
                      'Under Request Headers, copy the Cookie value.'
                    )}
                  </li>
                  <li>
                    {t('accounts.xiaomiMimo.stepPasteCookie', 'Paste it here and click Save.')}
                  </li>
                </ol>
              </div>
            </PopoverContent>
          </Popover>
        </div>
        <UnsealedCredentialNotice
          protection={cookieProtection}
          credentialName={t('accounts.xiaomiMimo.cookieTitle', 'MiMo session cookie')}
        />
        {unreadableNotice ? (
          <p className="text-xs text-muted-foreground">{unreadableNotice}</p>
        ) : null}
        <div className="flex gap-2">
          <Input
            id="xiaomi-mimo-cookie"
            type="password"
            disabled={credentialBusy || !cookieEditable}
            {...cookieField.props}
            value={cookieDraft}
            onChange={(e) => {
              saved.clear()
              setCookieDraft(e.target.value)
            }}
            placeholder={t(
              'accounts.xiaomiMimo.cookiePlaceholder',
              'Paste the Cookie header from DevTools'
            )}
            spellCheck={false}
            className="flex-1 text-xs"
          />
          <Button
            size="xs"
            onClick={() => {
              if (cookieField.validate()) {
                void saveCookie()
              }
            }}
            disabled={credentialBusy || !cookieEditable}
            className="h-7 shrink-0 text-xs"
          >
            {credentialBusy ? <Loader2 className="size-3 animate-spin" /> : null}
            {cookieConfigured
              ? t('accounts.xiaomiMimo.replace', 'Replace')
              : t('accounts.xiaomiMimo.save', 'Save')}
          </Button>
          {cookieConfigured ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void clearCookie()}
              disabled={credentialBusy || !editable}
              className="h-7 shrink-0 text-xs text-muted-foreground hover:text-foreground"
            >
              {t('accounts.xiaomiMimo.forgetCookie', 'Forget cookie')}
            </Button>
          ) : null}
        </div>
        {cookieField.hint}
        {saved.statusRegion}
        {editable && !sessionCookieSupported ? (
          <p className="text-xs text-muted-foreground">
            {host.label === null
              ? t(
                  'accounts.xiaomiMimo.cookieNeedsDesktopLocal',
                  'Session cookies can only be sent from the Orca desktop app.'
                )
              : hostNamed
                ? t(
                    'accounts.xiaomiMimo.cookieNeedsDesktop',
                    '{{host}} has no Orca desktop app to send a session cookie from.',
                    { host: host.label }
                  )
                : t(
                    'accounts.xiaomiMimo.cookieNeedsDesktopNoName',
                    'The remote server has no Orca desktop app to send a session cookie from.'
                  )}
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {t(
            'accounts.xiaomiMimo.cookieExpires',
            'Cookie expires when you sign out in the browser.'
          )}
        </p>
        {cookieConfigured &&
        xiaomiMimoRateLimits?.status === 'ok' &&
        xiaomiMimoRateLimits.error === null ? (
          <p className="text-xs text-muted-foreground">
            {t('accounts.xiaomiMimo.lastRefresh', 'Last refresh: {{value0}}', {
              value0: formatUiRelativeTime(
                -Math.max(0, now - xiaomiMimoRateLimits.updatedAt),
                intlLocale
              )
            })}
          </p>
        ) : null}
      </SearchableSetting>
    </AccountProvider>
  )
}
