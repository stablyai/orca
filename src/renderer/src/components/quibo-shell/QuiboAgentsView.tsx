import type React from 'react'
import { useState } from 'react'
import { GitBranch, Plus } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { QuiboOrgSnapshot, QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import type { QuiboCloudSession } from '../../../../shared/quibo/cloud-session'
import { QuiboAgentPlaceBadge } from './QuiboAgentPlaceBadge'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import { QuiboFleetTree } from './QuiboFleetTree'
import type { QuiboSessionsReading } from './quibo-computer-sessions'
import { QuiboSessionsNotice } from './QuiboSessionsNotice'
import { ticketForSession } from './quibo-session-ticket'
import type { QuiboComputerOption, QuiboMachineOverview, QuiboSectionId } from './quibo-shell-types'
import type { QuiboCloudSessionsByComputer } from './use-quibo-cloud-sessions'

export type QuiboSessionTab = {
  id: string
  label: string
  subtitle: string
  active: boolean
  live: boolean
  /** Its ticket's agent waits for a person, so it is not counted as running. */
  waiting: boolean
  /** Engine ticket slug (`ticket-<n>-<id>`) of the session's workspace, when it runs one. */
  ticketSlug: string | null
  /** The computer it runs on. */
  computerId?: string
}

type QuiboAgentsViewProps = {
  activeComputer: QuiboComputerOption
  activeOrg: QuiboOrgSummary | null
  snapshot: QuiboOrgSnapshot | null
  fleet?: readonly QuiboMachineOverview[]
  sessionTabs: readonly QuiboSessionTab[]
  /** Whether the computer's lists arrived; without it an empty list means there are none. */
  sessionsReading?: QuiboSessionsReading
  onRetrySessions?: () => void
  cloudSessions: QuiboCloudSessionsByComputer
  onSelectComputer?: (hostId: string) => void
  onSelectOrg?: (orgName: string) => void
  onSelectSession: (id: string) => void
  onOpenCloudSession: (session: QuiboCloudSession) => void
  onTeleport: (session: QuiboCloudSession, computer: QuiboComputerOption) => void
  onNewSession: () => void
  onNavigate: (section: QuiboSectionId) => void
  terminalSlot: React.ReactNode
}

const EMPTY_FLEET: readonly QuiboMachineOverview[] = []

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

export function QuiboAgentsView({
  activeComputer,
  activeOrg,
  snapshot,
  fleet = EMPTY_FLEET,
  sessionTabs,
  sessionsReading,
  onRetrySessions,
  cloudSessions,
  onSelectComputer,
  onSelectOrg,
  onSelectSession,
  onOpenCloudSession,
  onTeleport,
  onNewSession,
  onNavigate,
  terminalSlot
}: QuiboAgentsViewProps): React.JSX.Element {
  const t = useTranslate()
  const [treeOpen, setTreeOpen] = useState(true)
  const activeTab = sessionTabs.find((tab) => tab.active) ?? null
  const matchedTicket = ticketForSession(activeTab, snapshot?.tickets ?? [])
  const stages = pipelineStages(t)
  const stageIdx = stageIndexFor(matchedTicket?.status)

  return (
    <div
      data-testid="quibo-agents-view"
      className="flex min-h-0 flex-1 overflow-hidden bg-[#0b0b0c] text-[#ececef]"
    >
      {treeOpen && fleet.length > 0 ? (
        <QuiboFleetTree
          fleet={fleet}
          activeHostId={activeComputer.id}
          activeOrgName={activeOrg?.name ?? null}
          sessionTabs={sessionTabs}
          cloudSessions={cloudSessions}
          onSelectComputer={(id) => onSelectComputer?.(id)}
          onSelectOrg={(name) => onSelectOrg?.(name)}
          onSelectSession={onSelectSession}
          onOpenCloudSession={onOpenCloudSession}
          onTeleport={onTeleport}
        />
      ) : null}

      {/* Center: session tabs + real terminal */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#141416]">
        <div className="flex h-[38px] shrink-0 items-center justify-between gap-2 border-b border-[#232327] bg-[#101012] px-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {fleet.length > 0 ? (
              <button
                type="button"
                onClick={() => setTreeOpen((prev) => !prev)}
                title={
                  treeOpen
                    ? t('quibo.shell.agents.hideTree', 'Hide fleet tree')
                    : t('quibo.shell.agents.showTree', 'Show fleet tree')
                }
                className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11.5px] transition-colors ${
                  treeOpen
                    ? 'border-[#2f2f36] bg-[#1c1c20] text-[#ececef]'
                    : 'border-transparent text-[#6e6e77] hover:bg-[#1c1c20]/60 hover:text-[#ececef]'
                }`}
              >
                <GitBranch className="size-3" />
                {t('quibo.shell.agents.tree', 'Tree')}
              </button>
            ) : null}
            {sessionTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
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
          {sessionTabs.length === 0 && sessionsReading && sessionsReading.state !== 'ready' ? (
            <QuiboSessionsNotice reading={sessionsReading} onRetry={onRetrySessions} />
          ) : sessionTabs.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
              <div className="text-[14px] font-medium text-[#ececef]">
                {t('quibo.shell.agents.noSessions', 'No active agent sessions on {{computer}}', {
                  computer: activeComputer.label
                })}
              </div>
              <div className="max-w-sm text-[12.5px] text-[#6e6e77]">
                {t(
                  'quibo.shell.agents.noSessionsHint',
                  'Start a new workspace session or pick a repository in Apps to open a live Claude terminal.'
                )}
              </div>
              <button
                type="button"
                onClick={onNewSession}
                className="rounded-md bg-[#ececef] px-3.5 py-1.5 text-[12.5px] font-semibold text-[#0b0b0c] hover:opacity-90"
              >
                {t('quibo.shell.agents.startSession', 'Start Claude session')}
              </button>
            </div>
          ) : null}
          <div
            className={
              sessionTabs.length === 0 ? 'hidden' : 'flex min-h-0 flex-1 flex-col overflow-hidden'
            }
          >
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
                <span className="text-[#ececef]">{activeComputer.label}</span>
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
              {activeTab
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
    </div>
  )
}
