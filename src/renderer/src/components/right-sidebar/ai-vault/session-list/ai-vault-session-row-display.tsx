import {
  antigravitySessionOrigin,
  isAntigravityReferenceSession
} from '../../../../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import type React from 'react'
import { Badge } from '@/components/ui/badge'
import { WorktreeHostContextBadge } from '@/components/sidebar/workspace-card/host/WorktreeHostContextBadge'
import RepoBadgeLabel from '@/components/repo/RepoBadgeLabel'
import { AgentStateDot, type AgentDotState } from '@/components/agent/status/AgentStateDot'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'

import { useRepoById } from '@/store/repos/use-repository-catalog'
import { resolveRepoBadgeColor } from '../../../../../../shared/repository/appearance/repo-badge-color'
import { splitWorktreeIdForFilesystem } from '../../../../../../shared/worktree/id'
import {
  isAiVaultSessionRecoverableEmpty,
  type AiVaultScope,
  type AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { SessionTime } from './ai-vault-session-time'
import { aiVaultSessionMessageCountKnown } from '../../../../../../shared/ai-vault/session-display/cursor-acp-session-path'
import { sessionModelLabel } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-display'
import { agentLabel } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import {
  aiVaultWorktreeStatusLabel,
  shouldShowAiVaultWorktreeStatusBadge,
  shouldShowAiVaultSessionWorktreeLine
} from '@/lib/agent-session/resume/history/ai-vault-session-worktree-affordances'
import type { AiVaultSessionWorktreeInfo } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'

export function getSessionDetailsId(sessionId: string): string {
  return `ai-vault-session-details-${sessionId.replace(/[^A-Za-z0-9_-]/g, '-')}`
}

export function SessionMetadata({
  session,
  liveState,
  updatedAt,
  worktreeInfo,
  vaultScope,
  sourceHostLabel
}: {
  session: AiVaultSession
  liveState: AgentDotState | null
  updatedAt: string
  worktreeInfo: AiVaultSessionWorktreeInfo | null
  vaultScope: AiVaultScope
  sourceHostLabel?: string
}) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const modelLabel = sessionModelLabel(session)
  const origin = antigravitySessionOrigin(session.filePath)
  const creditsSpent = session.creditsSpent
  const lastResponseTokens = session.lastResponseTokens
  const hasUsage = creditsSpent !== undefined || lastResponseTokens !== undefined
  return (
    <div
      data-testid="ai-vault-session-metadata"
      className="mt-1 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-1.5 gap-y-0.5 text-[11px] leading-4 text-muted-foreground"
    >
      {hasUsage ? (
        <div className="col-span-2 flex min-w-0 items-center gap-4 tabular-nums">
          {creditsSpent !== undefined ? (
            <span>
              {`${t('auto.components.status.bar.tooltip.f21b2ba897', 'Credits')}: ${creditsSpent.toLocaleString(intlLocale, { maximumFractionDigits: 2 })}`}
            </span>
          ) : null}
          {lastResponseTokens !== undefined ? (
            <span>
              {t('auto.components.stats.usage.overview.sections.tokenTotal', '{{tokens}} tokens', {
                tokens: lastResponseTokens.toLocaleString(intlLocale)
              })}
            </span>
          ) : null}
        </div>
      ) : null}
      <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
        <AgentIcon agent={session.agent} size={14} />
      </span>
      <div className="flex min-w-0 items-center gap-1.5">
        {/* Most finished panes are done; reserve dots for live attention states. */}
        {liveState && liveState !== 'done' ? <AgentStateDot state={liveState} /> : null}
        <span className="min-w-0 shrink-[2] truncate">{agentLabel(session.agent)}</span>
        {sourceHostLabel ? (
          <WorktreeHostContextBadge
            label={sourceHostLabel}
            className="min-w-0 shrink"
            title={t('aiVault.searchHitSourceHost', 'Found on {{value0}}', {
              value0: sourceHostLabel
            })}
          />
        ) : null}
        {isAntigravityReferenceSession(session) ? (
          <Badge
            variant="outline"
            title={t(
              'aiVault.antigravityReferenceDescription',
              'Continues in a new Antigravity CLI conversation using this transcript as a reference.'
            )}
          >
            {origin === 'antigravity-ide'
              ? t('aiVault.antigravityIdeToCli', 'IDE → CLI')
              : origin === 'antigravity-acp'
                ? t('aiVault.antigravityChatToCli', 'Chat → CLI')
                : t('aiVault.antigravity2ToCli', '2.0 → CLI')}
          </Badge>
        ) : null}
        {aiVaultSessionMessageCountKnown(session) ? (
          <span className="shrink-0 tabular-nums">
            {t('auto.components.right.sidebar.AiVaultSessionRow.messageCount', '{{value0}} msgs', {
              value0: session.messageCount
            })}
          </span>
        ) : null}
        {session.subagentTranscriptCount > 0 ? (
          <>
            <span className="shrink-0 text-muted-foreground/55">·</span>
            <span className="shrink-0 tabular-nums">
              {session.subagentTranscriptCount === 1
                ? t(
                    'auto.components.right.sidebar.AiVaultSessionRow.subagentCountSingular',
                    '1 subagent'
                  )
                : t(
                    'auto.components.right.sidebar.AiVaultSessionRow.subagentCountPlural',
                    '{{value0}} subagents',
                    { value0: session.subagentTranscriptCount }
                  )}
            </span>
          </>
        ) : null}
        {isAiVaultSessionRecoverableEmpty(session) ? (
          <>
            <span className="shrink-0 text-muted-foreground/55">·</span>
            <span className="shrink-0 rounded-sm border border-dashed border-border/70 px-1 py-0 text-[10px] font-medium leading-4 text-muted-foreground">
              {t('auto.components.right.sidebar.AiVaultSessionRow.recoverableBadge', 'Not saved')}
            </span>
          </>
        ) : null}
        <span className="shrink-0 text-muted-foreground/55">·</span>
        <SessionTime value={updatedAt} />
        {modelLabel ? (
          <>
            <span className="shrink-0 text-muted-foreground/55">·</span>
            <span className="min-w-0 truncate" title={modelLabel}>
              {modelLabel}
            </span>
          </>
        ) : null}
      </div>
      {shouldShowAiVaultSessionWorktreeLine(worktreeInfo, { vaultScope }) ? (
        <div className="col-span-2 min-w-0">
          <SessionWorktreeLine worktreeInfo={worktreeInfo} vaultScope={vaultScope} />
        </div>
      ) : null}
    </div>
  )
}

function SessionWorktreeLine({
  worktreeInfo,
  vaultScope
}: {
  worktreeInfo: AiVaultSessionWorktreeInfo
  vaultScope: AiVaultScope
}): React.JSX.Element {
  const t = useTranslate()
  const repoId = worktreeInfo.worktreeId
    ? (splitWorktreeIdForFilesystem(worktreeInfo.worktreeId)?.repoId ?? null)
    : null
  const repo = useRepoById(repoId)

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {shouldShowAiVaultWorktreeStatusBadge(worktreeInfo.status, { vaultScope }) ? (
        <span className="shrink-0 rounded-sm border border-sidebar-border bg-sidebar-accent/45 px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground">
          {aiVaultWorktreeStatusLabel(worktreeInfo.status, worktreeInfo.worktreeId, t)}
        </span>
      ) : null}
      <Badge
        variant="outline"
        className="h-5 max-w-full gap-1 border-border/70 bg-background px-1.5 py-0 text-[11px] font-medium"
        title={worktreeInfo.label}
      >
        <RepoBadgeLabel
          name={worktreeInfo.label}
          color={resolveRepoBadgeColor(repo?.badgeColor)}
          repo={repo}
          className="min-w-0 max-w-full"
          badgeClassName="size-1.5"
        />
      </Badge>
    </div>
  )
}

export function conversationRoleLabel(
  role: AiVaultSession['previewMessages'][number]['role'],
  t: Translate = translate
): string {
  if (role === 'user') {
    return t('auto.components.right.sidebar.AiVaultSessionRow.userRole', 'You')
  }
  if (role === 'assistant') {
    return t('auto.components.right.sidebar.AiVaultSessionRow.agentRole', 'Agent')
  }
  if (role === 'tool') {
    return t('auto.components.right.sidebar.AiVaultSessionRow.toolRole', 'Tool')
  }
  if (role === 'system') {
    return t('auto.components.right.sidebar.AiVaultSessionRow.systemRole', 'System')
  }
  return t('auto.components.right.sidebar.AiVaultSessionRow.sessionRole', 'Session')
}
