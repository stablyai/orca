import { ExternalLink } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { ProviderRefresh, ProviderSection } from '../ProviderSection'
import { SetupCommand } from './SetupCommand'
import {
  REMOTE_CLI_PROVIDER_META,
  remoteCliHeaderCopy,
  type RemoteCliUsageProvider
} from './remote-cli-usage-section-copy'

const commands = { grok: 'grok login', cursor: 'cursor-agent login', copilot: 'copilot login' }

export function CliProviderSection({
  provider,
  loading,
  signedIn,
  identity,
  expired,
  unavailable,
  failed,
  refreshing,
  onRefresh,
  children
}: {
  provider: RemoteCliUsageProvider
  loading: boolean
  signedIn: boolean
  identity?: string | null
  expired?: boolean
  unavailable?: boolean
  failed: boolean
  refreshing: boolean
  onRefresh: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const meta = REMOTE_CLI_PROVIDER_META[provider]
  const header = remoteCliHeaderCopy(provider, t)
  return (
    <ProviderSection
      id={meta.sectionId}
      title={header.title}
      icon={<AgentIcon agent={meta.agent} size={18} />}
      status={
        loading
          ? t('accounts.loading', 'Loading…')
          : unavailable
            ? t('accounts.usageUnavailable', 'Usage unavailable')
            : signedIn
              ? (identity ?? t('accounts.signedIn', 'Signed in'))
              : t('accounts.signedOut', 'Signed out')
      }
      error={
        expired
          ? t('accounts.signInExpired', 'Sign-in expired')
          : failed
            ? t('accounts.refreshFailed', 'Refresh failed')
            : null
      }
      action={
        <ProviderRefresh
          label={t('accounts.refreshProvider', 'Refresh {{provider}} usage', {
            provider: header.title
          })}
          onRefresh={onRefresh}
          busy={refreshing}
        />
      }
    >
      {children}
      <div className="flex flex-wrap items-center gap-3">
        {!loading && !unavailable && (!signedIn || expired) ? (
          <SetupCommand command={provider === 'grok' && expired ? 'grok' : commands[provider]} />
        ) : null}
        <a
          href={meta.docsUrl}
          target="_blank"
          onClick={openAppHttpLinkFromAnchor}
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {header.linkLabel}
          <ExternalLink aria-hidden="true" className="size-3" />
        </a>
      </div>
    </ProviderSection>
  )
}
