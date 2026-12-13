// New bot → Orca Cloud: the creator agrees that the bot runs on their agent login (DESIGN 6.5.1).
// Consent is theirs alone, so it is an explicit, unchecked box that says who pays.
import React from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { openOrcaCloudSignInSheet } from '@/components/settings/agent-accounts/sign-in-sheet/orca-cloud-sign-in-sheet-store'
import { reloadOrcaCloudAgentAccounts } from '@/lib/orca-cloud/orca-cloud-agent-accounts-store'
import type { CloudBotLoginLink } from './cloud-bot-agent-login'
import { cloudBotLoginProvider, type CloudBotLoginAgent } from './cloud-bot-login-provider'

export function CloudBotAgentLoginConsent({
  agent,
  link,
  consented,
  onConsentedChange
}: {
  /** Whose login the new bot runs on: names the provider throughout. */
  agent: CloudBotLoginAgent
  link: CloudBotLoginLink
  consented: boolean
  onConsentedChange: (consented: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const provider = cloudBotLoginProvider(agent)
  const usable = link === 'linked' || link === 'unknown'
  const fix =
    link === 'not_linked'
      ? {
          line: t(
            'cloudBots.login.notLinkedAgent',
            'Link your {{provider}} login to Orca Cloud first. It’s set up once for all your cloud work.',
            { provider }
          ),
          action: t('cloudBots.login.linkAgent', 'Link {{provider}}', { provider })
        }
      : link === 'expired'
        ? {
            line: t(
              'cloudBots.login.expiredAgent',
              'Your {{provider}} login for Orca Cloud expired.',
              {
                provider
              }
            ),
            action: t('cloudBots.login.signInAgain', 'Sign in again')
          }
        : null
  return (
    <div className="space-y-2 rounded-lg border border-border px-3 py-2.5">
      <div className="flex items-start gap-2.5">
        <span aria-hidden className="mt-0.5 shrink-0">
          <AgentIcon agent={agent} size={16} />
        </span>
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="block text-sm font-medium">
            {t('cloudBots.login.titleAgent', 'Runs on your {{provider}} login', { provider })}
          </span>
          <span className="block text-xs text-muted-foreground">
            {t(
              'cloudBots.login.disclosureAgent',
              'Every request to this bot, from you or a teammate, uses your {{provider}} account. Orca never shows the login to the bot or its machine.',
              { provider }
            )}
          </span>
        </span>
      </div>
      {link === 'loading' ? (
        <Skeleton className="ml-6.5 h-4 w-48" />
      ) : link === 'provider_off' ? (
        <p className="pl-6.5 text-xs text-muted-foreground">
          {t(
            'cloudBots.login.providerOffAgent',
            'Orca Cloud can’t use {{provider}} logins right now. Try again later.',
            { provider }
          )}
        </p>
      ) : link === 'unknown' ? (
        // Not the same as linked: the check couldn't run. Create still works, since the server
        // checks the login again when the bot is set up, but the creator can check it here first.
        <div className="flex items-center gap-2 pl-6.5">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            {t(
              'cloudBots.login.unknownAgent',
              'Couldn’t check your {{provider}} login. Orca checks it again when the bot is created.',
              { provider }
            )}
          </p>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void reloadOrcaCloudAgentAccounts()}
          >
            {t('cloudBots.retry', 'Retry')}
          </Button>
        </div>
      ) : fix ? (
        <div className="flex items-center gap-2 pl-6.5">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">{fix.line}</p>
          <Button type="button" variant="outline" size="xs" onClick={openOrcaCloudSignInSheet}>
            {fix.action}
          </Button>
        </div>
      ) : null}
      {usable ? (
        <div className="flex items-center gap-2 pl-6.5">
          <Checkbox
            id="cloud-bot-login-consent"
            checked={consented}
            onCheckedChange={(checked) => onConsentedChange(checked === true)}
          />
          <label htmlFor="cloud-bot-login-consent" className="text-sm">
            {t('cloudBots.login.consentAgent', 'Use my {{provider}} login for this bot', {
              provider
            })}
          </label>
        </div>
      ) : null}
    </div>
  )
}
