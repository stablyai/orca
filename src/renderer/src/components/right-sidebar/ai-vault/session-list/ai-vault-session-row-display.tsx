import {
  antigravitySessionOrigin,
  isAntigravityReferenceSession
} from '../../../../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import type React from 'react'
import { Check, CornerDownRight, Layers, ListTree, MessageSquare } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { WorktreeHostContextBadge } from '@/components/sidebar/workspace-card/host/WorktreeHostContextBadge'
import { AgentStateDot, type AgentDotState } from '@/components/agent/status/AgentStateDot'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'

import type { AiVaultScope, AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { aiVaultSessionMessageCountKnown } from '../../../../../../shared/ai-vault/session-display/cursor-acp-session-path'
import { sessionModelLabel } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-display'
import { agentLabel } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import {
  aiVaultWorktreeStatusLabel,
  shouldShowAiVaultWorktreeStatusBadge,
  shouldShowAiVaultSessionWorktreeLine
} from '@/lib/agent-session/resume/history/ai-vault-session-worktree-affordances'
import type { AiVaultSessionWorktreeInfo } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'
import { shortSessionId } from './ai-vault-session-short-id'

export function SessionMetadata({
  id,
  session,
  liveState,
  detailsExpanded,
  worktreeInfo,
  vaultScope,
  sourceHostLabel,
  onCopyId
}: {
  id: string
  session: AiVaultSession
  liveState: AgentDotState | null
  detailsExpanded: boolean
  worktreeInfo: AiVaultSessionWorktreeInfo | null
  vaultScope: AiVaultScope
  sourceHostLabel?: string
  onCopyId?: () => void
}) {
  const t = useTranslate()
  const modelLabel = detailsExpanded ? sessionModelLabel(session) : null
  const origin = antigravitySessionOrigin(session.filePath)
  const agent = agentLabel(session.agent)
  const role =
    session.subagentSource === 'orca'
      ? t('aiVault.orcaWorker', 'Orca worker')
      : session.subagentSource || session.subagent
        ? t('aiVault.codexSubagent', 'Sub-agent')
        : null
  const workspace =
    !detailsExpanded && shouldShowAiVaultSessionWorktreeLine(worktreeInfo, { vaultScope })
      ? worktreeInfo
      : null
  const children =
    session.subagentTranscriptCount > 0
      ? t('aiVault.childSessions', '{{count}} child sessions', {
          count: session.subagentTranscriptCount,
          defaultValue_one: '{{count}} child session'
        })
      : null
  const showCount = aiVaultSessionMessageCountKnown(session) && session.messageCount > 0
  const status =
    workspace &&
    workspace.status !== 'current' &&
    shouldShowAiVaultWorktreeStatusBadge(workspace.status, { vaultScope })
      ? aiVaultWorktreeStatusLabel(workspace.status, workspace.worktreeId, t)
      : null
  const trailing = role ?? children
  const secondary = [status, role && children].filter(Boolean).join(' · ')
  return (
    <div
      id={id}
      data-testid="ai-vault-session-metadata"
      className="mt-1.5 flex min-w-0 flex-col gap-1 text-2xs leading-4 text-muted-foreground"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <MetadataIcon label={agent}>
            <AgentIcon agent={session.agent} size={14} />
          </MetadataIcon>
          {liveState && liveState !== 'done' ? <AgentStateDot state={liveState} /> : null}
          {workspace ? <SessionWorkspace workspace={workspace} /> : null}
          {modelLabel ? (
            <span className="truncate" title={modelLabel}>
              {modelLabel}
            </span>
          ) : null}
          {showCount ? (
            <SessionMessageCount
              count={session.messageCount}
              className={cn('ml-1', workspace && trailing && '@max-[280px]/ai-vault:hidden')}
            />
          ) : null}
          {session.sessionId ? (
            onCopyId ? (
              <button
                type="button"
                data-testid="ai-vault-session-short-id"
                className="ml-1 shrink-0 rounded-sm font-mono text-2xs tabular-nums text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                title={session.sessionId}
                aria-label={`${t('auto.components.right.sidebar.AiVaultSessionRow.copySessionId', 'Copy Session ID')}: ${session.sessionId}`}
                onClick={(event) => {
                  event.stopPropagation()
                  onCopyId()
                }}
              >
                {shortSessionId(session.sessionId)}
              </button>
            ) : (
              <span
                data-testid="ai-vault-session-short-id"
                className="ml-1 shrink-0 font-mono text-2xs tabular-nums text-muted-foreground"
                title={session.sessionId}
              >
                {shortSessionId(session.sessionId)}
              </span>
            )
          ) : null}
        </div>
        {trailing ? (
          <span
            className="ml-auto flex max-w-[46%] shrink-0 items-center gap-1 pl-1"
            title={trailing}
          >
            {role ? (
              <CornerDownRight className="size-3 shrink-0" aria-hidden="true" />
            ) : (
              <ListTree className="size-3 shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">{trailing}</span>
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 empty:hidden">
        {sourceHostLabel ? (
          <WorktreeHostContextBadge
            label={sourceHostLabel}
            className="max-w-full shrink"
            title={t('aiVault.searchHitSourceHost', 'Found on {{value0}}', {
              value0: sourceHostLabel
            })}
          />
        ) : null}
        {secondary ? <span className="min-w-0 wrap-anywhere tabular-nums">{secondary}</span> : null}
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
      </div>
    </div>
  )
}

function MetadataIcon({
  label,
  className,
  children
}: {
  label: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={label}
          className={cn('inline-flex shrink-0 items-center gap-1', className)}
        >
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" align="start" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function SessionMessageCount({ count, className }: { count: number; className?: string }) {
  const t = useTranslate()
  const label = t('aiVault.messageCount', '{{count}} messages', {
    count,
    defaultValue_one: '{{count}} message'
  })
  return (
    <MetadataIcon label={label} className={cn('text-2xs tabular-nums', className)}>
      <MessageSquare className="size-3" aria-hidden="true" />
      {count}
    </MetadataIcon>
  )
}

function SessionWorkspace({
  workspace
}: {
  workspace: AiVaultSessionWorktreeInfo
}): React.JSX.Element {
  const t = useTranslate()
  const status = aiVaultWorktreeStatusLabel(workspace.status, workspace.worktreeId, t)
  return (
    <span className="ml-1 flex min-w-0 items-center gap-1" title={`${status} · ${workspace.label}`}>
      <Layers className="size-3 shrink-0" aria-hidden="true" />
      <span dir={/[\\/]/.test(workspace.label) ? 'rtl' : 'auto'} className="truncate text-left">
        <bdi>{workspace.label}</bdi>
      </span>
      {workspace.status === 'current' ? (
        <>
          <Check
            className="hidden size-3 shrink-0 @max-[320px]/ai-vault:block"
            aria-hidden="true"
          />
          <span className="shrink-0 @max-[320px]/ai-vault:sr-only">
            {t('aiVault.currentWorkspaceHint', '(current)')}
          </span>
        </>
      ) : null}
    </span>
  )
}

export function conversationRoleLabel(
  role: AiVaultSession['previewMessages'][number]['role'],
  t: Translate = translate,
  session?: AiVaultSession
): string {
  if (role === 'user' && (session?.subagentSource || session?.subagent)) {
    return t('aiVault.prompt', 'Prompt')
  }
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
