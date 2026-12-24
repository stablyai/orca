import type React from 'react'
import { ArrowLeft, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  QuiboEngineTicket,
  QuiboOrgSummary
} from '../../../../shared/quibo/control-room-types'
import { QuiboAgentPlaceBadge } from './QuiboAgentPlaceBadge'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import type { QuiboSessionTab } from './QuiboAgentsView'
import type { QuiboSectionId } from './quibo-shell-types'

function pipelineStages(t: Translate): string[] {
  return [
    t('quibo.shell.agents.stageSpec', 'Spec'),
    t('quibo.shell.agents.stageImplement', 'Implement'),
    t('quibo.shell.agents.stageReview', 'Review'),
    t('quibo.shell.agents.stageMerge', 'Merge')
  ]
}

function stageIndexFor(status: string | undefined): number {
  if (status === 'done') {
    return 3
  }
  if (status === 'needs-approval' || status === 'needs-owner') {
    return 2
  }
  if (status === 'running' || status === 'stopping') {
    return 1
  }
  return 0
}

/** One agent's terminal or chat, with its ticket beside it. */
export function QuiboAgentSession({
  activeOrg,
  sessionTabs,
  ticket: matchedTicket,
  agentName,
  hasWorkspace,
  onBack,
  onSelectSession,
  onNewSession,
  onNavigate,
  terminalSlot
}: {
  activeOrg: QuiboOrgSummary | null
  sessionTabs: readonly QuiboSessionTab[]
  /** The open session's ticket. */
  ticket: QuiboEngineTicket | null
  /** The standing agent whose chat is open, if one is. */
  agentName: string | null
  hasWorkspace: boolean
  onBack: () => void
  onSelectSession: (id: string) => void
  onNewSession: () => void
  onNavigate: (section: QuiboSectionId) => void
  terminalSlot: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const activeTab = sessionTabs.find((tab) => tab.active) ?? null
  // A standing agent's own session already stands in the strip under the agent's name.
  const stripTabs = agentName ? sessionTabs.filter((tab) => !tab.active) : sessionTabs
  const stages = pipelineStages(t)
  const stageIdx = stageIndexFor(matchedTicket?.status)

  return (
    <>
      {/* Center: session tabs + real terminal */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#141416]">
        <div className="flex h-[38px] shrink-0 items-center justify-between gap-2 border-b border-[#232327] bg-[#101012] px-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            <Button
              variant="ghost"
              size="xs"
              data-testid="quibo-agents-back"
              className="shrink-0"
              onClick={onBack}
            >
              <ArrowLeft />
              {t('quibo.shell.agents.back', 'All agents')}
            </Button>
            {agentName ? (
              <span
                data-agent-owner={activeTab?.owner}
                data-agent-live={activeTab?.live || undefined}
                data-agent-waiting={activeTab?.waiting || undefined}
                className="max-w-60 shrink-0 truncate rounded-md bg-secondary px-2.5 py-1 text-xs font-medium"
              >
                {agentName}
              </span>
            ) : null}
            {stripTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                data-agent-owner={tab.owner}
                data-agent-live={tab.live || undefined}
                data-agent-waiting={tab.waiting || undefined}
                onClick={() => onSelectSession(tab.id)}
                className={`inline-flex max-w-[240px] shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-[12px] transition-colors ${
                  tab.active
                    ? 'border-[#2f2f36] bg-[#1c1c20] font-medium text-[#ececef]'
                    : 'border-transparent bg-transparent text-[#6e6e77] hover:bg-[#1c1c20]/60 hover:text-[#a1a1aa]'
                }`}
              >
                <span className="text-[#d97757]">✳</span>
                <span className="truncate">{tab.label}</span>
                <QuiboAgentPlaceBadge place="local" />
                {tab.waiting ? (
                  <QuiboAgentWaitingBadge />
                ) : tab.live ? (
                  <span className="size-1.5 shrink-0 rounded-full bg-[#34d399]" />
                ) : null}
              </button>
            ))}
            <button
              type="button"
              onClick={onNewSession}
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[12px] text-[#6e6e77] transition-colors hover:bg-[#1c1c20] hover:text-[#ececef]"
            >
              <Plus className="size-3.5" />
              {t('quibo.shell.agents.newSession', 'New session')}
            </button>
          </div>
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {hasWorkspace ? null : (
            <div className="flex flex-1 items-center justify-center p-8 text-[13px] text-muted-foreground">
              {t('quibo.shell.agents.sessionClosed', 'This session is no longer open.')}
            </div>
          )}
          <div className={hasWorkspace ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'hidden'}>
            {terminalSlot}
          </div>
        </div>
      </div>

      {/* Right 320px Ticket context panel */}
      <aside className="hidden w-[320px] shrink-0 flex-col border-l border-[#232327] bg-[#111113] xl:flex">
        <div className="flex items-center justify-between border-b border-[#1c1c20] px-4 py-3">
          <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[#ececef]">
            <span>{t('quibo.shell.agents.ticketContext', 'Ticket context')}</span>
            {matchedTicket ? (
              <span className="font-mono text-[11.5px] font-normal text-[#6e6e77]">
                {matchedTicket.cardId}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => onNavigate('tasks')}
            className="rounded border border-[#232327] bg-[#1c1c20] px-2 py-0.5 text-[11px] text-[#a1a1aa] hover:text-[#ececef]"
          >
            {t('quibo.shell.agents.openTasks', 'Tasks ↗')}
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto scrollbar-sleek p-4">
          {matchedTicket ? (
            <>
              <div className="text-[14px] leading-snug font-semibold text-[#ececef]">
                {matchedTicket.title}
              </div>

              <div>
                <div className="mb-2 text-[10.5px] font-semibold tracking-[0.06em] text-[#6e6e77] uppercase">
                  {t('quibo.shell.agents.pipelineStage', 'Pipeline stage')}
                </div>
                <div className="flex items-center gap-1 text-[11px]">
                  {stages.map((stage, idx) => (
                    <div key={stage} className="flex items-center gap-1">
                      <span
                        className={`rounded border px-2 py-0.5 ${
                          idx === stageIdx
                            ? 'border-[#3a3a42] bg-[#25252a] font-medium text-[#ececef]'
                            : idx < stageIdx
                              ? 'border-[#232327] bg-[#1c1c20] text-[#a1a1aa]'
                              : 'border-[#1c1c20] bg-[#141417] text-[#52525b]'
                        }`}
                      >
                        {stage}
                        {idx < stageIdx ? ' ✓' : ''}
                      </span>
                      {idx < stages.length - 1 ? <span className="text-[#52525b]">→</span> : null}
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-[84px_1fr] gap-y-2 border-t border-[#1c1c20] pt-3 text-[12px]">
                <span className="text-[#6e6e77]">{t('quibo.shell.agents.status', 'Status')}</span>
                <span className="font-medium text-[#ececef]">
                  {activeTab?.waiting
                    ? t('quibo.shell.agents.waiting', 'Waiting')
                    : matchedTicket.status}
                </span>
                <span className="text-[#6e6e77]">
                  {t('quibo.shell.agents.organisation', 'Organisation')}
                </span>
                <span className="text-[#ececef]">{activeOrg?.name ?? '—'}</span>
                <span className="text-[#6e6e77]">{t('quibo.shell.agents.host', 'Host')}</span>
                <span className="text-[#ececef]">{activeTab?.computerName ?? '—'}</span>
                {matchedTicket.workflowName ? (
                  <>
                    <span className="text-[#6e6e77]">
                      {t('quibo.shell.agents.workflow', 'Workflow')}
                    </span>
                    <span className="font-mono text-[11.5px] text-[#a1a1aa]">
                      {matchedTicket.workflowName}
                    </span>
                  </>
                ) : null}
              </div>
            </>
          ) : (
            <div className="rounded-lg border border-[#1c1c20] bg-[#131316] p-3.5 text-[12px] text-[#6e6e77]">
              {agentName
                ? t(
                    'quibo.shell.agents.botHasNoTicket',
                    '{{name}} is one of your own agents. Its chat is not tied to a ticket.',
                    { name: agentName }
                  )
                : activeTab
                  ? t(
                      'quibo.shell.agents.noTicketForSession',
                      '{{session}} ({{project}}) is not working on a ticket.',
                      { session: activeTab.label, project: activeTab.subtitle }
                    )
                  : t(
                      'quibo.shell.agents.noTicketHint',
                      'Select a session tab or launch a ticket from Tasks to see its context here.'
                    )}
            </div>
          )}

          {sessionTabs.length > 1 ? (
            <div className="border-t border-[#1c1c20] pt-3">
              <div className="mb-2 text-[10.5px] font-semibold tracking-[0.06em] text-[#6e6e77] uppercase">
                {t('quibo.shell.agents.otherSessions', 'Other sessions')}
              </div>
              <div className="flex flex-col gap-1.5">
                {sessionTabs
                  .filter((tab) => tab.id !== activeTab?.id)
                  .slice(0, 4)
                  .map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => onSelectSession(tab.id)}
                      className="flex items-center justify-between gap-2 rounded-md border border-[#1c1c20] bg-[#131316] px-2.5 py-2 text-left hover:border-[#2f2f36]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12px] font-medium text-[#ececef]">
                          {tab.label}
                        </div>
                        <div className="truncate text-[11px] text-[#6e6e77]">{tab.subtitle}</div>
                      </div>
                      <QuiboAgentPlaceBadge place="local" />
                      {tab.waiting ? (
                        <QuiboAgentWaitingBadge />
                      ) : tab.live ? (
                        <span className="size-1.5 shrink-0 rounded-full bg-[#34d399]" />
                      ) : null}
                    </button>
                  ))}
              </div>
            </div>
          ) : null}
        </div>

        <div className="flex items-center gap-2 border-t border-[#1c1c20] p-3.5">
          <button
            type="button"
            onClick={() => onNavigate('needs-you')}
            className="flex-1 rounded-md bg-[#ececef] px-3 py-1.5 text-[12px] font-semibold text-[#0b0b0c] hover:opacity-90"
          >
            {t('quibo.shell.agents.openNeedsYou', 'Open Needs you')}
          </button>
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="rounded-md border border-[#2f2f36] bg-[#1c1c20] px-3 py-1.5 text-[12px] font-medium text-[#ececef] hover:bg-[#222226]"
          >
            {t('quibo.shell.nav.home', 'Home')}
          </button>
        </div>
      </aside>
    </>
  )
}
