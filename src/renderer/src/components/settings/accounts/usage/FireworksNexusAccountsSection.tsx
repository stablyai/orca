import { useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { ExternalLink, Loader2, RefreshCw, ShieldCheck } from 'lucide-react'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { runWithFinally } from '@/lib/run-with-finally'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { FireworksNexusStatus } from '../../../../../../shared/agent-accounts/usage-credentials/fireworks-nexus-status'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { AccountProvider } from '../account-provider'
import {
  ACCOUNTS_FIREWORKS_NEXUS_SECTION_ID,
  getAccountsFireworksNexusUsageRowSearchEntry
} from '../accounts-fireworks-nexus-search'
import type { UsageCredentialAccess, UsageCredentialHost } from './usage-credential-host'
import { useFireworksNexusStatus } from './use-fireworks-nexus-status'
import { FireworksNexusIcon } from '../../../status-bar/accounts/provider-icons'

const NEXUS_SITE_URL = 'https://nexus.fireworks.ai'

const HARNESS_LABELS: Readonly<Record<string, string>> = {
  claude: 'Claude Code',
  'claude-desktop': 'Claude Desktop',
  codex: 'Codex',
  chatgpt: 'ChatGPT',
  opencode: 'OpenCode',
  pi: 'Pi',
  cursor: 'Cursor',
  vscode: 'VS Code',
  'copilot-cli': 'Copilot CLI',
  'copilot-app': 'Copilot',
  deepseek: 'DeepSeek Harness',
  hermes: 'Hermes',
  factory: 'Droid'
}

function harnessLabel(id: string): string {
  return HARNESS_LABELS[id] ?? id
}

function formatKeyExpiry(iso: string | null, locale: string): string | null {
  if (!iso) {
    return null
  }
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    return null
  }
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(date)
}

function statusSummary(status: FireworksNexusStatus, t: Translate): string {
  if (!status.cliAvailable) {
    return t(
      'auto.components.settings.FireworksNexusAccountsSection.cliMissing',
      'Nexus CLI not found'
    )
  }
  if (status.error) {
    return status.error
  }
  if (status.signedIn) {
    return t(
      'auto.components.settings.FireworksNexusAccountsSection.signedIn',
      'Signed in to Fireworks Nexus'
    )
  }
  return t(
    'auto.components.settings.FireworksNexusAccountsSection.signedOut',
    'Not signed in to Fireworks Nexus'
  )
}

function harnessesLine(status: FireworksNexusStatus, t: Translate): string {
  const routed = status.harnesses.filter((harness) => harness.enabled)
  if (routed.length === 0) {
    return t(
      'auto.components.settings.FireworksNexusAccountsSection.noRoutedHarnesses',
      'No harness is routed through Nexus yet. Run `nexus <harness> on` in a terminal.'
    )
  }
  return t(
    'auto.components.settings.FireworksNexusAccountsSection.routedHarnesses',
    'Routed harnesses: {{harnesses}}',
    { harnesses: routed.map((harness) => harnessLabel(harness.id)).join(', ') }
  )
}

/** Nexus is read-only, so its unsupported-host notice asks to update Orca to read status, not save a key. */
function nexusAccessNotice(
  host: UsageCredentialHost,
  access: UsageCredentialAccess,
  t: Translate,
  hostNamed: boolean
): string | null {
  if (host.label === null) {
    return null
  }
  if (!hostNamed) {
    if (access === 'checking') {
      return t(
        'auto.components.settings.usageCredentialHost.nexus.checkingNoName',
        'Checking the remote server…'
      )
    }
    if (access === 'outdated') {
      return t(
        'auto.components.settings.usageCredentialHost.nexus.outdatedNoName',
        'Update Orca on the remote server to read Fireworks Nexus status.'
      )
    }
    return access === 'unreachable'
      ? t(
          'auto.components.settings.usageCredentialHost.nexus.unreachableNoName',
          'Could not reach the remote server to read Fireworks Nexus status.'
        )
      : null
  }
  if (access === 'checking') {
    return t('auto.components.settings.usageCredentialHost.nexus.checking', 'Checking {{host}}…', {
      host: host.label
    })
  }
  if (access === 'outdated') {
    return t(
      'auto.components.settings.usageCredentialHost.nexus.outdated',
      'Update Orca on {{host}} to read Fireworks Nexus status.',
      { host: host.label }
    )
  }
  return access === 'unreachable'
    ? t(
        'auto.components.settings.usageCredentialHost.nexus.unreachable',
        'Could not reach {{host}} to read Fireworks Nexus status.',
        { host: host.label }
      )
    : null
}

function cliMissingHelp(t: Translate, hostLabel: string | null, hostNamed: boolean): string {
  if (hostLabel === null) {
    return t(
      'auto.components.settings.FireworksNexusAccountsSection.cliMissingHelp',
      'Install the Nexus CLI (`nexus`) on this computer and run `nexus login` to track Fireworks plan usage.'
    )
  }
  return !hostNamed
    ? t(
        'auto.components.settings.FireworksNexusAccountsSection.cliMissingOnHostHelpNoName',
        'Install the Nexus CLI (`nexus`) on the remote server and run `nexus login` to track Fireworks plan usage.'
      )
    : t(
        'auto.components.settings.FireworksNexusAccountsSection.cliMissingOnHostHelp',
        'Install the Nexus CLI (`nexus`) on {{host}} and run `nexus login` to track Fireworks plan usage.',
        { host: hostLabel }
      )
}

function signedOutHelp(t: Translate, hostLabel: string | null, hostNamed: boolean): string {
  if (hostLabel === null) {
    return t(
      'auto.components.settings.FireworksNexusAccountsSection.signedOutHelp',
      'Run `nexus login` in a terminal on this computer to sign in. Orca only reads Nexus status and never sees your key.'
    )
  }
  return !hostNamed
    ? t(
        'auto.components.settings.FireworksNexusAccountsSection.signedOutOnHostHelpNoName',
        'Run `nexus login` in a terminal on the remote server to sign in. Orca only reads Nexus status and never sees your key.'
      )
    : t(
        'auto.components.settings.FireworksNexusAccountsSection.signedOutOnHostHelp',
        'Run `nexus login` in a terminal on {{host}} to sign in. Orca only reads Nexus status and never sees your key.',
        { host: hostLabel }
      )
}

function usageRows(
  limits: ProviderRateLimits | null
): { kind: 'session' | 'monthly'; usedPercent: number }[] {
  const rows: { kind: 'session' | 'monthly'; usedPercent: number }[] = []
  if (limits?.session) {
    rows.push({ kind: 'session', usedPercent: limits.session.usedPercent })
  }
  if (limits?.monthly) {
    rows.push({ kind: 'monthly', usedPercent: limits.monthly.usedPercent })
  }
  return rows
}

export function FireworksNexusAccountsSection({
  host,
  hostNamed,
  fireworksNexusRateLimits
}: {
  host: UsageCredentialHost
  /** False when host.label is the generic remote fallback, which cannot fill a {{host}} slot. */
  hostNamed: boolean
  fireworksNexusRateLimits: ProviderRateLimits | null
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const hostLabel = host.label
  const webClient = isWebClientLocation()
  const usage = fireworksNexusRateLimits
  const { status, access, reading, refresh } = useFireworksNexusStatus(usage?.updatedAt, host.owner)
  const [refreshing, setRefreshing] = useState(false)

  const detailsUnavailable = webClient || status?.detailsUnavailable === true
  const accessNotice = nexusAccessNotice(host, access, t, hostNamed)
  const configured = status?.signedIn === true
  const rows = usageRows(usage)
  const expiry = formatKeyExpiry(status?.keyExpiresAt ?? null, locale)
  const usageError =
    usage && (usage.status === 'error' || usage.status === 'unavailable')
      ? (usage.error ?? null)
      : null
  const depleted = status?.creditStanding?.status === 'depleted'

  const handleRefresh = async (): Promise<void> => {
    setRefreshing(true)
    await runWithFinally(
      () => refresh(),
      () => setRefreshing(false)
    )
  }

  return (
    <AccountProvider
      id={ACCOUNTS_FIREWORKS_NEXUS_SECTION_ID}
      usageOnly
      name="Fireworks Nexus"
      limits={usage}
      configured={configured}
      title={
        <span className="flex items-center gap-2">
          <FireworksNexusIcon size={16} />
          {t('auto.components.settings.FireworksNexusAccountsSection.title', 'Fireworks Nexus')}
        </span>
      }
      description={t(
        'auto.components.settings.FireworksNexusAccountsSection.subtitle',
        'Show Fireworks Nexus plan usage in the status bar. Nexus routes Claude Code, Codex, Pi, and other harnesses through Fireworks.'
      )}
      action={
        <a
          href={NEXUS_SITE_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {t('auto.components.settings.FireworksNexusAccountsSection.siteLink', 'Open Nexus')}
          <ExternalLink className="size-3" />
        </a>
      }
    >
      <div className="flex items-start gap-3 py-3">
        <ShieldCheck
          className={cn(
            'mt-0.5 size-4 shrink-0',
            configured ? 'text-foreground' : 'text-muted-foreground'
          )}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          {accessNotice ? (
            <p className="text-xs font-medium">{accessNotice}</p>
          ) : detailsUnavailable ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.FireworksNexusAccountsSection.detailsUnavailable',
                'Fireworks Nexus details are only readable on the computer running Orca.'
              )}
            </p>
          ) : status ? (
            <>
              <p className="text-xs font-medium">{statusSummary(status, t)}</p>
              {status.signedIn ? (
                <>
                  {status.email ? (
                    <p className="text-xs text-muted-foreground">{status.email}</p>
                  ) : null}
                  {expiry ? (
                    <p className="text-xs text-muted-foreground">
                      {t(
                        'auto.components.settings.FireworksNexusAccountsSection.keyExpires',
                        'Nexus key expires {{date}}',
                        { date: expiry }
                      )}
                    </p>
                  ) : null}
                  <p className="text-xs text-muted-foreground">{harnessesLine(status, t)}</p>
                </>
              ) : !status.cliAvailable ? (
                <p className="text-xs text-muted-foreground">
                  {cliMissingHelp(t, hostLabel, hostNamed)}
                </p>
              ) : status.error ? null : (
                <p className="text-xs text-muted-foreground">
                  {signedOutHelp(t, hostLabel, hostNamed)}
                </p>
              )}
              {depleted ? (
                <p className="text-xs text-destructive">
                  {t(
                    'auto.components.settings.FireworksNexusAccountsSection.creditsDepleted',
                    'Nexus plan credits are used up. Add credits in the Nexus billing settings.'
                  )}
                </p>
              ) : null}
              {usageError ? <p className="text-xs text-destructive">{usageError}</p> : null}
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.FireworksNexusAccountsSection.readingStatus',
                'Reading Fireworks Nexus status…'
              )}
            </p>
          )}
        </div>
        {hostLabel === null ? (
          <Button
            variant="outline"
            size="xs"
            disabled={refreshing || reading}
            onClick={() => void handleRefresh()}
            className="shrink-0"
          >
            {refreshing || reading ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <RefreshCw className="size-3" />
            )}
            {t('auto.components.settings.FireworksNexusAccountsSection.refresh', 'Refresh')}
          </Button>
        ) : null}
      </div>

      {rows.length > 0 ? <SearchableUsageRows rows={rows} /> : null}
    </AccountProvider>
  )
}

function SearchableUsageRows({
  rows
}: {
  rows: { kind: 'session' | 'monthly'; usedPercent: number }[]
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SearchableSetting
      {...getAccountsFireworksNexusUsageRowSearchEntry()}
      className="space-y-2 py-3 text-xs"
    >
      <p className="font-medium">
        {t('auto.components.settings.FireworksNexusAccountsSection.usageTitle', 'Plan usage')}
      </p>
      {rows.map((row) => (
        <div key={row.kind} className="flex items-center gap-2 text-xs">
          <Badge variant="secondary">
            <span className="tabular-nums">{Math.round(row.usedPercent)}%</span>
          </Badge>
          <span className="text-muted-foreground">
            {row.kind === 'session'
              ? t(
                  'auto.components.settings.FireworksNexusAccountsSection.window.session',
                  '5-hour session'
                )
              : t(
                  'auto.components.settings.FireworksNexusAccountsSection.window.monthly',
                  'Monthly plan'
                )}
          </span>
        </div>
      ))}
    </SearchableSetting>
  )
}
