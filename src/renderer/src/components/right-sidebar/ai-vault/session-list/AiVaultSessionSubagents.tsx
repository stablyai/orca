import { useId } from 'react'
import type React from 'react'
import { Bot, ChevronRight, FileJson, Play } from 'lucide-react'
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { SessionMessageCount } from './ai-vault-session-row-display'
import {
  SubagentExpansionProvider,
  subagentTranscriptKey,
  useSubagentExpansion
} from './ai-vault-subagent-expansion'
import { useSubagentSessions } from './use-subagent-sessions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { AgentStateDot, type AgentDotState } from '@/components/agent/status/AgentStateDot'
import {
  isAiVaultSessionResumableContent,
  type AiVaultSession,
  type AiVaultSubagentRunStatus
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { canOpenAiVaultSessionLogInOrca } from '@/lib/agent-session/history/ai-vault-session-path-actions'
import { openAiVaultSessionLogInOrca } from '@/lib/agent-session/history/ai-vault-session-log-open'
import { useTranslate } from '@/i18n/use-translate'
import {
  aiVaultSessionResumeLabel,
  type AiVaultSessionResumeState
} from '@/lib/agent-session/resume/history/ai-vault-session-resume'

export type AiVaultSubagentResumeActions = {
  getState: (session: AiVaultSession) => AiVaultSessionResumeState
  onResume: (session: AiVaultSession, worktreeId: string) => void
}

function isIndependentlyResumableSubagent(session: AiVaultSession): boolean {
  return (
    session.agent === 'omp' &&
    Boolean(session.subagent) &&
    Boolean(session.sessionId.trim()) &&
    session.sessionId !== session.subagent?.parentSessionId &&
    Boolean(session.filePath.trim()) &&
    isAiVaultSessionResumableContent(session)
  )
}

/** `resume` null: the lines offer no action at all, not even View Log. */
type SectionProps = { session: AiVaultSession; resume?: AiVaultSubagentResumeActions | null }

export function SessionSubagentsSection(props: SectionProps): React.JSX.Element | null {
  const expansion = useSubagentExpansion()
  if (
    props.session.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    props.session.subagentTranscriptCount === 0
  ) {
    return null
  }
  const key = subagentTranscriptKey(props.session)
  const branch = <SubagentsBranch key={key} {...props} ancestors={[key]} />
  return expansion ? (
    branch
  ) : (
    <SubagentExpansionProvider key={key}>{branch}</SubagentExpansionProvider>
  )
}

function SubagentsBranch({
  session,
  resume,
  ancestors
}: SectionProps & { ancestors: string[] }): React.JSX.Element {
  const t = useTranslate()
  const subagents = useSubagentSessions(session)
  return (
    <section className="space-y-1.5" aria-busy={subagents.status === 'loading'}>
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
        <Bot className="size-3" />
        <span>
          {t(
            'auto.components.right.sidebar.AiVaultSessionSubagents.subagentsCount',
            'Subagents ({{value0}})',
            { value0: subagents.sessions.length }
          )}
        </span>
      </div>
      {subagents.showLoading ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t('aiVault.subagents.loading', 'Loading subagents…')}
        </p>
      ) : null}
      {subagents.status === 'error' ? (
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
          <span>{t('aiVault.subagents.loadError', 'Could not load all subagents.')}</span>
          <Button
            variant="ghost"
            size="xs"
            onClick={(event) => {
              event.stopPropagation()
              subagents.retry()
            }}
          >
            {t('common.retry', 'Retry')}
          </Button>
        </div>
      ) : null}
      {subagents.status === 'loaded' && subagents.sessions.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('aiVault.subagents.empty', 'No subagents found.')}
        </p>
      ) : null}
      <div className="space-y-1.5">
        {subagents.sessions.map((child) => (
          <SubagentBranchRow
            key={subagentTranscriptKey(child)}
            session={child}
            resume={resume}
            ancestors={ancestors}
          />
        ))}
      </div>
    </section>
  )
}

function SubagentBranchRow({
  session,
  resume,
  ancestors
}: SectionProps & { ancestors: string[] }): React.JSX.Element {
  const t = useTranslate()
  const expansion = useSubagentExpansion()
  const contentId = useId()
  const locator = subagentTranscriptKey(session)
  const key = JSON.stringify([...ancestors, locator])
  const expandable =
    session.agent === 'omp' &&
    session.executionHostId === LOCAL_EXECUTION_HOST_ID &&
    session.subagentTranscriptCount > 0 &&
    !ancestors.includes(locator)
  const open = expandable && Boolean(expansion?.expanded.has(key))
  const label = t(
    'auto.components.right.sidebar.AiVaultSessionSubagents.subagentsCount',
    'Subagents ({{value0}})',
    { value0: session.subagentTranscriptCount }
  )
  return (
    <Collapsible open={open} onOpenChange={(value) => expansion?.setExpanded(key, value)}>
      <SubagentSessionLine
        session={session}
        resume={resume}
        disclosure={
          expandable ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <CollapsibleTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={label}
                    aria-controls={contentId}
                    onClick={(event) => event.stopPropagation()}
                    className="shrink-0 text-muted-foreground"
                  >
                    <ChevronRight className={cn('size-3.5', open && 'rotate-90')} />
                  </Button>
                </CollapsibleTrigger>
              </TooltipTrigger>
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          ) : null
        }
      />
      <CollapsibleContent
        id={contentId}
        className={cn('space-y-1.5 pt-1.5', ancestors.length < 4 && 'pl-3')}
      >
        {open ? (
          <SubagentsBranch session={session} resume={resume} ancestors={[...ancestors, locator]} />
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  )
}

// Map completed tasks to outcome done, but stopped/killed tasks to interruption.
const SUBAGENT_DOT_STATES: Record<AiVaultSubagentRunStatus, AgentDotState> = {
  running: 'working',
  completed: 'done',
  failed: 'failed',
  stopped: 'interrupted'
}

function SubagentSessionLine({
  session,
  resume,
  disclosure
}: {
  session: AiVaultSession
  resume?: AiVaultSubagentResumeActions | null
  disclosure?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const resumeState =
    resume && isIndependentlyResumableSubagent(session) ? resume.getState(session) : null
  const resumeLabel = resumeState ? aiVaultSessionResumeLabel(resumeState, t) : ''
  const viewLogLabel = t(
    'auto.components.right.sidebar.AiVaultSessionSubagents.viewLog',
    'View Log'
  )
  const dotState = session.subagent?.status ? SUBAGENT_DOT_STATES[session.subagent.status] : null

  return (
    <div className="min-w-0 space-y-1.5 rounded-md border border-sidebar-border/70 bg-sidebar-accent/25 px-2.5 py-1.5">
      <div className="flex min-w-0 items-center gap-1.5">
        {disclosure}
        {dotState ? (
          // Flex-center the dot rather than baseline-aligning an inline span.
          <span className="flex shrink-0 items-center">
            <AgentStateDot state={dotState} />
          </span>
        ) : null}
        <span
          dir="auto"
          className="min-w-0 flex-1 truncate text-start text-[12px] leading-[1.35] text-foreground/90"
          title={session.title}
        >
          {session.title}
        </span>
        {resumeState ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                draggable={false}
                disabled={resumeState.blocked || !resumeState.worktreeId}
                aria-label={resumeLabel}
                onClick={(event) => {
                  event.stopPropagation()
                  if (resumeState.worktreeId && !resumeState.blocked) {
                    resume?.onResume(session, resumeState.worktreeId)
                  }
                }}
                className="shrink-0 text-muted-foreground"
              >
                <Play className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {resumeLabel}
            </TooltipContent>
          </Tooltip>
        ) : null}
        {resume !== null && canOpenAiVaultSessionLogInOrca(session) ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                draggable={false}
                aria-label={viewLogLabel}
                onClick={(event) => {
                  event.stopPropagation()
                  void openAiVaultSessionLogInOrca(session)
                }}
                className="shrink-0 text-muted-foreground"
              >
                <FileJson className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {viewLogLabel}
            </TooltipContent>
          </Tooltip>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        {session.subagent?.agentType ? (
          <Badge
            variant="outline"
            className="h-5 min-w-0 truncate border-border/70 bg-background px-1.5 py-0 text-[10px] font-medium"
          >
            {session.subagent.agentType}
          </Badge>
        ) : null}
        <SessionMessageCount count={session.messageCount} />
      </div>
    </div>
  )
}
