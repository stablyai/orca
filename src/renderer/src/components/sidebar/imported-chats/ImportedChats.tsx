import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import { useRepos } from '@/store/repos/use-repository-catalog'
import { useAiVaultSessionRefresh } from '@/components/right-sidebar/ai-vault/scanning/ai-vault-session-refresh'
import { AiVaultScanIssueBanners } from '@/components/right-sidebar/ai-vault/scanning/AiVaultScanIssueBanners'
import { buildAiVaultSessionProjectById } from '@/components/right-sidebar/ai-vault/scope/ai-vault-session-projects'
import { SessionTime } from '@/components/right-sidebar/ai-vault/session-list/ai-vault-session-time'
import { isAntigravityReferenceSession } from '../../../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import {
  type AiVaultSession,
  aiVaultAgentLabel,
  isAiVaultSessionResumableContent
} from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { isOrcaJournalSessionPath } from '../../../../../shared/ai-vault/session-display/orca-journal-session-path'
import {
  type AiVaultSessionGroup,
  groupAiVaultSessions
} from '../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import { DEFAULT_AI_VAULT_SCAN_LIMIT } from '../../../../../shared/ai-vault/scanning/ai-vault-session-depth'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { useOpenImportedChat } from './use-open-imported-chat'

const ALL_PATHS: string[] = []
const PAGE_SIZE = 10
const rowClass = 'w-full min-w-0 justify-start'

function isImportedAgent(agent: AiVaultSession['agent']): boolean {
  return agent === 'claude' || agent === 'codex' || agent === 'antigravity'
}

function isLocalChat(session: AiVaultSession): boolean {
  return (
    session.executionHostId === LOCAL_EXECUTION_HOST_ID &&
    isImportedAgent(session.agent) &&
    !session.subagent &&
    !isOrcaJournalSessionPath(session.filePath) &&
    isAiVaultSessionResumableContent(session)
  )
}

export default function ImportedChats({
  onCollapse,
  onImported
}: {
  onCollapse: () => void
  onImported?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const repos = useRepos()
  const allWorktrees = useAllWorktrees()
  const projectHostSetupProjection = useProjectHostSetupProjection()
  const [scanAll, setScanAll] = useState(false)
  const {
    sessions: history,
    scanResult,
    error,
    refresh,
    loading
  } = useAiVaultSessionRefresh(
    ALL_PATHS,
    LOCAL_EXECUTION_HOST_ID,
    scanAll ? 'unlimited' : DEFAULT_AI_VAULT_SCAN_LIMIT,
    false,
    'transient-local'
  )
  const sessions = useMemo(() => history.filter(isLocalChat), [history])
  const groups = useMemo(() => {
    const sessionProjectById = buildAiVaultSessionProjectById({
      sessions,
      repos,
      worktrees: allWorktrees,
      projectHostSetupProjection
    })
    return groupAiVaultSessions(sessions, 'project', { sessionProjectById })
  }, [allWorktrees, projectHostSetupProjection, repos, sessions])
  const importResult = scanResult && {
    ...scanResult,
    issues: scanResult.issues.filter(
      (issue) => issue.kind === 'host' || isImportedAgent(issue.agent)
    )
  }
  const openChat = useOpenImportedChat({ sessions, repos, allWorktrees })
  const [limit, setLimit] = useState(PAGE_SIZE)
  useEffect(() => {
    if (sessions.length > 0) {
      onImported?.()
    }
  }, [onImported, sessions.length])

  const refreshLabel = t('sidebar.importedChats.refresh', 'Refresh imported chats')
  return (
    <>
      <div className="flex items-center text-muted-foreground">
        <Button
          variant="ghost-inset"
          size="toolbar"
          className={cn(rowClass, 'flex-1')}
          aria-expanded
          onClick={onCollapse}
        >
          <ChevronDown className="size-3.5" />
          <span className="truncate">{t('sidebar.importedChats.title', 'Imported chats')}</span>
          <span className="text-[11px] tabular-nums">{sessions.length}</span>
        </Button>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost-inset"
              size="icon-xs"
              disabled={loading}
              aria-label={refreshLabel}
              onClick={() => void refresh({ force: true })}
            >
              <RefreshCw
                className={cn('size-3', loading && 'animate-spin motion-reduce:animate-none')}
              />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{refreshLabel}</TooltipContent>
        </Tooltip>
      </div>
      <div className="scrollbar-sleek min-h-0 overflow-y-auto" aria-busy={loading}>
        {error && (
          <p role="alert" className="px-1.5 py-1 text-xs text-destructive">
            {error}
          </p>
        )}
        <AiVaultScanIssueBanners scanResult={importResult} />
        {!error && sessions.length === 0 && (
          <p className="px-1.5 py-1 text-xs text-muted-foreground" role="status">
            {loading
              ? t('sidebar.importedChats.loading', 'Looking for local chats…')
              : t(
                  'sidebar.importedChats.empty',
                  'No local Codex, Claude Code or Antigravity chats found.'
                )}
          </p>
        )}
        {groups.slice(0, limit).map((group, index) => (
          <ProjectChats
            key={group.key}
            group={group}
            initiallyOpen={index < 2}
            openChat={openChat}
          />
        ))}
        {groups.length > limit && (
          <Button
            variant="ghost-inset"
            size="toolbar"
            className={rowClass}
            onClick={() => setLimit(limit + PAGE_SIZE)}
          >
            {t('sidebar.importedChats.moreProjects', 'Show more projects')}
          </Button>
        )}
        {!scanAll && !loading && !error && (
          <Button
            variant="ghost-inset"
            size="toolbar"
            className={rowClass}
            onClick={() => setScanAll(true)}
          >
            {t('sidebar.importedChats.scanAll', 'Scan all local chats')}
          </Button>
        )}
      </div>
    </>
  )
}

function ProjectChats({
  group,
  initiallyOpen,
  openChat
}: {
  group: AiVaultSessionGroup
  initiallyOpen: boolean
  openChat: (session: AiVaultSession) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(initiallyOpen)
  const [limit, setLimit] = useState(PAGE_SIZE)
  return (
    <>
      <Button
        variant="ghost-inset"
        size="toolbar"
        className={rowClass}
        aria-expanded={expanded}
        title={group.sessions[0]?.cwd ?? group.label}
        onClick={() => setExpanded(!expanded)}
      >
        <ChevronRight className={cn('size-3.5 text-muted-foreground', expanded && 'rotate-90')} />
        <span className="truncate">{group.label}</span>
        <span className="text-[11px] tabular-nums text-muted-foreground">
          {group.sessions.length}
        </span>
      </Button>
      {expanded && (
        <div className="pl-3">
          {group.sessions.slice(0, limit).map((session) => {
            const reference = isAntigravityReferenceSession(session)
            const agent = aiVaultAgentLabel(session.agent)
            const title = session.title || agent
            const description = reference
              ? t(
                  'aiVault.antigravityReferenceDescription',
                  'Continues in a new Antigravity CLI conversation using this transcript as a reference.'
                )
              : agent
            return (
              <Button
                key={session.id}
                variant="ghost-inset"
                size="toolbar"
                className={rowClass}
                title={`${description}\n${title}`}
                aria-label={`${title} · ${description}`}
                onClick={() => openChat(session)}
              >
                <AgentIcon agent={session.agent} size={14} />
                <span className="min-w-0 flex-1 truncate text-left font-normal">{title}</span>
                {reference ? (
                  <span className="text-[11px] text-muted-foreground">
                    {t('sidebar.importedChats.newCli', 'New CLI')}
                  </span>
                ) : (
                  <SessionTime value={session.updatedAt ?? session.modifiedAt} />
                )}
              </Button>
            )
          })}
          {group.sessions.length > limit && (
            <Button
              variant="ghost-muted-inset"
              size="toolbar"
              className={rowClass}
              onClick={() => setLimit(limit + PAGE_SIZE)}
            >
              {t('sidebar.importedChats.moreChats', 'Show more chats')}
            </Button>
          )}
        </div>
      )}
    </>
  )
}
