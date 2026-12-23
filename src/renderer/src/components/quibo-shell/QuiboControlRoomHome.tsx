import { formatComputerName } from './QuiboTopBar'
import type React from 'react'
import { RefreshCw } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type {
  QuiboMachineHealth,
  QuiboOrgSnapshot,
  QuiboOrgSummary
} from '../../../../shared/quibo/control-room-types'
import { ControlRoomBottomCards } from './ControlRoomBottomCards'
import { computerNameAndAddress } from './quibo-computer-name-address'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import { QuiboSourceActionButton } from './QuiboSourceActionButton'
import { relativeAge } from './quibo-relative-age'
import { countNeedsYou, type QuiboSourcedApproval, type QuiboWorkItems } from './quibo-work-items'
import type {
  QuiboClaudeLimits,
  QuiboComputerOption,
  QuiboMachineOverview,
  QuiboSectionId,
  QuiboSprintCounts
} from './quibo-shell-types'
import type { QuiboComputerAgents } from './quibo-computer-agents'
import type { QuiboOrgAutomations } from './use-quibo-org-automations'

type RunningSessionItem = {
  id: string
  title: string
  subtitle: string
  detail: string
  waiting?: boolean
  onOpen: () => void
}

type QuiboControlRoomHomeProps = {
  activeComputer: QuiboComputerOption
  activeOrg: QuiboOrgSummary | null
  snapshot: QuiboOrgSnapshot | null
  workItems: QuiboWorkItems
  sprintCounts: QuiboSprintCounts
  health: QuiboMachineHealth | null
  healthChecking?: boolean
  fleet?: readonly QuiboMachineOverview[]
  onSelectComputer?: (hostId: string) => void
  automations: QuiboOrgAutomations
  computerAgents: ReadonlyMap<string, QuiboComputerAgents>
  claudeLimits: QuiboClaudeLimits
  runningSessions: readonly RunningSessionItem[]
  /** Same live count as the Agents badge (engine or open sessions). */
  liveAgentCount: number
  /** Agents that wait for a person, which the live count leaves out. */
  waitingAgentCount?: number
  busyActionId: string | null
  actionNotice: string | null
  onNavigate: (section: QuiboSectionId) => void
  onApprove: (approval: QuiboSourcedApproval) => void
  onRefresh: () => void
}

export function QuiboControlRoomHome({
  activeComputer,
  activeOrg,
  snapshot,
  workItems,
  sprintCounts,
  health,
  healthChecking,
  fleet,
  onSelectComputer,
  automations,
  computerAgents,
  claudeLimits,
  runningSessions,
  liveAgentCount,
  waitingAgentCount = 0,
  busyActionId,
  actionNotice,
  onNavigate,
  onApprove,
  onRefresh
}: QuiboControlRoomHomeProps): React.JSX.Element {
  const t = useTranslate()
  const { approvals, needsHumanTickets, gateTickets } = workItems
  const showComputer = Boolean(activeComputer.isAllMachines) && (fleet?.length ?? 0) > 1
  const needsYouCount = activeComputer.isAllMachines
    ? countNeedsYou(workItems)
    : Math.max(approvals.length, needsHumanTickets.length)
  const itemsRead =
    snapshot?.online === true &&
    !snapshot.error &&
    !snapshot.unread?.some((part) => part === 'approvals' || part === 'tickets')
  const shownApprovals = approvals.slice(0, 3)
  const shownGateTickets = gateTickets.slice(0, 3 - shownApprovals.length)
  const shownSessions = runningSessions.slice(0, 3)
  const agentsKnown = snapshot?.online === true || liveAgentCount > 0 || shownSessions.length > 0
  const { name, address } = computerNameAndAddress(activeComputer, health)
  const hostDisplay = activeComputer.isAllMachines
    ? t('quibo.shell.computers.allMachinesCount', 'All Machines ({{value}})', {
        value: fleet?.length ?? 1
      })
    : address
      ? `${name} (${address})`
      : name

  return (
    <div
      data-testid="quibo-control-room-home"
      className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto scrollbar-sleek bg-[#0b0b0c] p-5 text-[#ececef]"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-2.5">
          <h1 className="text-[18px] font-semibold tracking-[-0.02em] text-[#ececef]">
            {t('quibo.shell.home.title', 'Control room')}
          </h1>
          <span className="text-[12.5px] text-[#6e6e77]">
            {activeOrg?.name ?? t('quibo.shell.home.selectOrganisation', 'Select an organisation')}
          </span>
        </div>
        <div className="flex items-center gap-3 text-[11.5px] text-[#6e6e77]">
          <span className="inline-flex items-center gap-1.5">
            <span
              className={
                snapshot?.online
                  ? 'size-[7px] rounded-full bg-[#34d399]'
                  : 'size-[7px] rounded-full bg-[#71717a]'
              }
            />
            <span>
              {hostDisplay} ·{' '}
              {snapshot?.online
                ? t('quibo.shell.engine.synced', 'Engine synced')
                : t('quibo.shell.engine.waiting', 'Waiting for engine')}
            </span>
          </span>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1 rounded border border-[#232327] bg-[#131316] px-2 py-1 text-[11px] text-[#a1a1aa] transition-colors hover:border-[#2f2f36] hover:text-[#ececef]"
          >
            <RefreshCw className="size-3" />
            {t('quibo.shell.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      {actionNotice ? (
        <div className="rounded-lg border border-[#2f2f36] bg-[#131316] px-3.5 py-2 text-[12px] text-[#ececef]">
          {actionNotice}
        </div>
      ) : null}

      {snapshot?.error ? (
        <div className="rounded-lg border border-[#f59e0b]/30 bg-[#f59e0b]/10 px-3.5 py-2.5 text-[12.5px] text-[#ececef]">
          {snapshot.error}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
        <section className="flex flex-col rounded-[10px] border border-[#232327] bg-[#131316] p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[#ececef]">
              <span className="size-[7px] rounded-full bg-[#f59e0b]" />
              <span>{t('quibo.shell.nav.needsYou', 'Needs you')}</span>
              <span className="inline-flex h-[18px] min-w-[20px] items-center justify-center rounded-full border border-[#f59e0b]/30 bg-[#f59e0b]/15 px-1.5 font-mono text-[11px] font-medium text-[#f59e0b]">
                {itemsRead || needsYouCount > 0 ? needsYouCount : '–'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('needs-you')}
              className="text-[11.5px] text-[#6e6e77] transition-colors hover:text-[#ececef]"
            >
              {t('quibo.shell.home.openQueue', 'Open queue →')}
            </button>
          </div>

          <div className="flex flex-1 flex-col gap-2">
            {approvals.length === 0 && needsHumanTickets.length === 0 ? (
              <div className="flex flex-1 items-center justify-center rounded-lg border border-[#1c1c20] bg-[#101012] p-6 text-center text-[12.5px] text-[#6e6e77]">
                {itemsRead
                  ? t(
                      'quibo.shell.home.allClear',
                      'All clear — nothing is waiting for your approval right now.'
                    )
                  : snapshot === null
                    ? t('quibo.shell.home.attentionLoading', 'Reading what is waiting for you…')
                    : t(
                        'quibo.shell.home.attentionUnread',
                        'Could not read what is waiting for you.'
                      )}
              </div>
            ) : (
              <>
                {shownApprovals.map((item) => (
                  <div
                    key={item.key}
                    className="flex items-center gap-3 rounded-lg border border-[#1c1c20] bg-[#101012] p-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 truncate text-[12.5px] font-medium text-[#ececef]">
                        <span className="font-mono text-[11.5px] text-[#6e6e77]">
                          {item.cardId}
                        </span>
                        <span className="truncate">{item.ticketTitle}</span>
                        {showComputer && item.source ? (
                          <span className="shrink-0 rounded border border-[#232327] bg-[#18181c] px-1.5 py-0.5 font-mono text-[10px] text-[#a1a1aa]">
                            {formatComputerName(item.source.computerName)}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 truncate text-[11.5px] text-[#6e6e77]">
                        {item.summary} · {relativeAge(t, item.createdAt)}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onNavigate('needs-you')}
                        className="rounded-md border border-[#2f2f36] bg-[#1c1c20] px-2.5 py-1 text-[11.5px] font-medium text-[#ececef] transition-colors hover:bg-[#222226]"
                      >
                        {t('quibo.shell.review', 'Review')}
                      </button>
                      {item.canDecide ? (
                        <QuiboSourceActionButton
                          source={item.source}
                          disabled={busyActionId === item.key}
                          onClick={() => onApprove(item)}
                          className="rounded-md bg-[#ececef] px-2.5 py-1 text-[11.5px] font-semibold text-[#0b0b0c] transition-opacity hover:opacity-90 disabled:opacity-50"
                        >
                          {busyActionId === item.key
                            ? t('quibo.shell.saving', 'Saving…')
                            : t('quibo.shell.approve', 'Approve')}
                        </QuiboSourceActionButton>
                      ) : null}
                    </div>
                  </div>
                ))}
                {shownGateTickets.map((ticket) => (
                  <div
                    key={ticket.key}
                    className="flex items-center gap-3 rounded-lg border border-[#1c1c20] bg-[#101012] p-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 truncate text-[12.5px] font-medium text-[#ececef]">
                        <span className="font-mono text-[11.5px] text-[#6e6e77]">
                          {ticket.cardId}
                        </span>
                        <span className="truncate">{ticket.title}</span>
                        {showComputer && ticket.source ? (
                          <span className="shrink-0 rounded border border-[#232327] bg-[#18181c] px-1.5 py-0.5 font-mono text-[10px] text-[#a1a1aa]">
                            {formatComputerName(ticket.source.computerName)}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 truncate text-[11.5px] text-[#6e6e77]">
                        {ticket.reason || ticket.status} · {relativeAge(t, ticket.updatedAt)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onNavigate('needs-you')}
                      className="rounded-md border border-[#2f2f36] bg-[#1c1c20] px-2.5 py-1 text-[11.5px] font-medium text-[#ececef] transition-colors hover:bg-[#222226]"
                    >
                      {t('quibo.shell.review', 'Review')}
                    </button>
                  </div>
                ))}
              </>
            )}
          </div>
        </section>

        <section className="flex flex-col rounded-[10px] border border-[#232327] bg-[#131316] p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[#ececef]">
              <span className="size-[7px] rounded-full bg-[#34d399]" />
              <span>{t('quibo.shell.home.agentsRunning', 'Agents running')}</span>
              <span
                data-testid="quibo-home-agents-active"
                className="inline-flex h-[18px] items-center gap-1 rounded-full border border-[#34d399]/30 bg-[#34d399]/15 px-2 font-mono text-[11px] font-medium text-[#34d399]"
              >
                <span className="size-1.5 rounded-full bg-[#34d399]" />
                {agentsKnown
                  ? t('quibo.shell.home.activeSessions', '{{count}} active', {
                      count: liveAgentCount
                    })
                  : '–'}
              </span>
              {waitingAgentCount > 0 ? <QuiboAgentWaitingBadge count={waitingAgentCount} /> : null}
            </div>
            <button
              type="button"
              onClick={() => onNavigate('agents')}
              className="text-[11.5px] text-[#6e6e77] transition-colors hover:text-[#ececef]"
            >
              {t('quibo.shell.home.allSessions', 'All sessions →')}
            </button>
          </div>

          <div className="flex flex-1 flex-col gap-2.5">
            {shownSessions.length === 0 ? (
              <div className="flex flex-1 items-center justify-center rounded-lg border border-[#1c1c20] bg-[#101012] p-6 text-center text-[12.5px] text-[#6e6e77]">
                {agentsKnown
                  ? t(
                      'quibo.shell.home.noAgents',
                      'No agents running right now. Launch a task or open Agents to start a session.'
                    )
                  : snapshot
                    ? t('quibo.shell.home.agentsUnread', 'Could not read the agents.')
                    : t('quibo.shell.home.agentsLoading', 'Reading agents…')}
              </div>
            ) : (
              shownSessions.map((session) => (
                <div
                  key={session.id}
                  className="flex flex-col gap-2 rounded-lg border border-[#1c1c20] bg-[#101012] p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2 text-[12.5px] font-semibold text-[#ececef]">
                      <span className="text-[#d97757]">✳</span>
                      <span className="truncate">{session.title}</span>
                      {session.waiting ? <QuiboAgentWaitingBadge /> : null}
                    </div>
                    <button
                      type="button"
                      onClick={session.onOpen}
                      className="shrink-0 rounded-md border border-[#2f2f36] bg-[#1c1c20] px-2.5 py-1 text-[11.5px] font-medium text-[#ececef] transition-colors hover:bg-[#222226]"
                    >
                      {t('quibo.shell.home.openTerminal', 'Open terminal')}
                    </button>
                  </div>
                  <div className="text-[11.5px] text-[#6e6e77]">{session.subtitle}</div>
                  <div className="truncate rounded border border-[#1c1c20] bg-[#141416] px-2.5 py-1.5 font-mono text-[11px] text-[#a1a1aa]">
                    {`> ${session.detail}`}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      <ControlRoomBottomCards
        sprintCounts={sprintCounts}
        tasksRead={sprintCounts.fromNotion || sprintCounts.total > 0 || itemsRead}
        automations={automations}
        health={health}
        healthChecking={healthChecking}
        orgName={activeOrg?.name ?? null}
        agents={computerAgents}
        claudeLimits={claudeLimits}
        activeComputer={activeComputer}
        fleet={fleet}
        onSelectComputer={onSelectComputer}
        onNavigate={onNavigate}
      />
    </div>
  )
}
