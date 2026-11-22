// New bot → Orca Cloud: the creator agrees that the bot runs on their Claude login (DESIGN 6.5.1).
// Consent is theirs alone, so it is an explicit, unchecked box that says who pays.
import React from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { openOrcaCloudSignInSheet } from '@/components/settings/agent-accounts/sign-in-sheet/orca-cloud-sign-in-sheet-store'
import type { CloudBotLoginLink } from './cloud-bot-agent-login'

export function CloudBotAgentLoginConsent({
  link,
  consented,
  onConsentedChange
}: {
  link: CloudBotLoginLink
  consented: boolean
  onConsentedChange: (consented: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const usable = link === 'linked' || link === 'unknown'
  const fix =
    link === 'not_linked'
      ? {
          line: t(
            'cloudBots.login.notLinked',
            'Link your Claude login to Orca Cloud first. It’s set up once for all your cloud work.'
          ),
          action: t('cloudBots.login.link', 'Link Claude')
        }
      : link === 'expired'
        ? {
            line: t('cloudBots.login.expired', 'Your Claude login for Orca Cloud expired.'),
            action: t('cloudBots.login.signInAgain', 'Sign in again')
          }
        : null
  return (
    <div className="space-y-2 rounded-lg border border-border px-3 py-2.5">
      <div className="flex items-start gap-2.5">
        <span aria-hidden className="mt-0.5 shrink-0">
          <AgentIcon agent="claude" size={16} />
        </span>
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="block text-sm font-medium">
            {t('cloudBots.login.title', 'Runs on your Claude login')}
          </span>
          <span className="block text-xs text-muted-foreground">
            {t(
              'cloudBots.login.disclosure',
              'Every request to this bot, from you or a teammate, uses your Claude subscription. Orca never shows the login to the bot or its machine.'
            )}
          </span>
        </span>
      </div>
      {link === 'loading' ? (
        <Skeleton className="ml-6.5 h-4 w-48" />
      ) : link === 'provider_off' ? (
        <p className="pl-6.5 text-xs text-muted-foreground">
          {t(
            'cloudBots.login.providerOff',
            'Orca Cloud can’t use Claude logins right now. Try again later.'
          )}
        </p>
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
          <Label htmlFor="cloud-bot-login-consent" className="text-sm font-normal">
            {t('cloudBots.login.consent', 'Use my Claude login for this bot')}
          </Label>
        </div>
      ) : null}
    </div>
  )
}
