import { useTranslate } from '@/i18n/use-translate'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { AiVaultScanIssueBanners } from '../right-sidebar/ai-vault/scanning/AiVaultScanIssueBanners'
import { useAiVaultSessionRefresh } from '../right-sidebar/ai-vault/scanning/ai-vault-session-refresh'
import { DEFAULT_AI_VAULT_SESSION_LIMIT } from '../right-sidebar/ai-vault/session-list/ai-vault-session-limit'
import { ClaudeUsageLoadingState } from './ClaudeUsageLoadingState'
import { UsageRecentSessionsTable } from './UsageRecentSessionsTable'

const ALL_WORKSPACES: readonly string[] = []

export function AntigravitySessionUsage({
  target
}: {
  target: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const { sessions, loading, error, scanResult } = useAiVaultSessionRefresh(
    ALL_WORKSPACES,
    target.kind === 'environment' ? toRuntimeExecutionHostId(target.environmentId) : 'local',
    DEFAULT_AI_VAULT_SESSION_LIMIT
  )
  const title = t('auto.components.stats.CodexUsagePane.0cb0983c07', 'Recent sessions')
  const rows = sessions
    .flatMap((session) => {
      const usage = session.antigravityTokenUsage
      if (session.agent !== 'antigravity' || !usage) {
        return []
      }
      return [
        {
          ...usage,
          sessionId: session.id,
          projectLabel: session.title,
          lastActiveAt: session.updatedAt ?? session.modifiedAt,
          model: session.model,
          totalTokens: session.totalTokens
        }
      ]
    })
    .slice(0, 20)

  if (loading && rows.length === 0) {
    return <ClaudeUsageLoadingState title={title} />
  }

  return (
    <>
      {error ? (
        <p role="alert" className="text-xs text-muted-foreground">
          {error}
        </p>
      ) : null}
      <AiVaultScanIssueBanners scanResult={scanResult} />
      <UsageRecentSessionsTable
        title={title}
        description={t(
          'usageSessions.antigravityQuotaScope',
          'Token and cache counts come from recorded model steps. Antigravity subscriptions do not provide per-session prices.'
        )}
        headings={[
          t('auto.components.stats.CodexUsagePane.0c36b100be', 'Last active'),
          t('auto.components.status.bar.tooltip.94038ad2fa', 'Session'),
          t('auto.components.stats.ClaudeUsagePane.1afc25eb06', 'Model'),
          t('usageSessions.modelSteps', 'Model steps'),
          t('auto.components.stats.ClaudeUsagePane.faf3444859', 'Input'),
          t('auto.components.stats.ClaudeUsagePane.a8b7487ff7', 'Output'),
          t('auto.components.stats.share.card.utils.cc28cb965e', 'Cache read')
        ]}
        unknownModel={t('auto.components.stats.ClaudeUsagePane.cfe2282ffa', 'Unknown')}
        rows={rows}
        getActivity={(row) => row.modelSteps}
        getCacheUsage={(row) => ({
          readTokens: row.cacheReadTokens,
          totalInputTokens: row.inputTokens + row.cacheReadTokens
        })}
      />
    </>
  )
}
