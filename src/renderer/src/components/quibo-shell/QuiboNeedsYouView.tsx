import type React from 'react'
import { useState } from 'react'
import { CheckCircle2, RefreshCw } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboOrgSnapshot, QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'

type QuiboNeedsYouViewProps = {
  activeOrg: QuiboOrgSummary | null
  snapshot: QuiboOrgSnapshot | null
  busyActionId: string | null
  actionNotice: string | null
  onDecide: (approvalId: string, decision: 'approved' | 'rejected') => void
  onLaunchTicket: (ticketId: string) => void
  onRefresh: () => void
}

export function QuiboNeedsYouView({
  activeOrg,
  snapshot,
  busyActionId,
  actionNotice,
  onDecide,
  onLaunchTicket,
  onRefresh
}: QuiboNeedsYouViewProps): React.JSX.Element {
  const t = useTranslate()
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const approvals = snapshot?.approvals ?? []
  const approvalTicketIds = new Set(approvals.map((a) => a.ticketId))
  const gateTickets = (snapshot?.tickets ?? []).filter(
    (ticket) =>
      (ticket.status === 'needs-approval' || ticket.status === 'needs-owner') &&
      !approvalTicketIds.has(ticket.id)
  )

  return (
    <div
      data-testid="quibo-needs-you-view"
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto scrollbar-sleek bg-[#0b0b0c] p-5 text-[#ececef]"
    >
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-[18px] font-semibold tracking-[-0.02em]">
            {t('quibo.shell.nav.needsYou', 'Needs you')}
          </h1>
          <p className="mt-0.5 text-[12.5px] text-[#6e6e77]">
            {activeOrg
              ? t(
                  'quibo.shell.needsYou.subtitle',
                  'Approvals, spec reviews, and agent questions for {{organisation}}',
                  { organisation: activeOrg.name }
                )
              : t(
                  'quibo.shell.needsYou.subtitleNoOrg',
                  'Approvals, spec reviews, and agent questions for this organisation'
                )}
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#232327] bg-[#131316] px-2.5 py-1.5 text-[12px] text-[#a1a1aa] hover:border-[#2f2f36] hover:text-[#ececef]"
        >
          <RefreshCw className="size-3.5" />
          {t('quibo.shell.refresh', 'Refresh')}
        </button>
      </div>

      {actionNotice ? (
        <div className="rounded-lg border border-[#2f2f36] bg-[#131316] px-3.5 py-2 text-[12px] text-[#ececef]">
          {actionNotice}
        </div>
      ) : null}

      {snapshot?.error ? (
        <div className="rounded-lg border border-[#f59e0b]/30 bg-[#f59e0b]/10 px-4 py-3 text-[12.5px] text-[#ececef]">
          {snapshot.error}
        </div>
      ) : approvals.length === 0 && gateTickets.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-[10px] border border-[#232327] bg-[#131316] p-10 text-center">
          <CheckCircle2 className="size-7 text-[#34d399]" />
          <div className="text-[14px] font-medium text-[#ececef]">
            {t('quibo.shell.needsYou.empty', 'Nothing needs you right now')}
          </div>
          <div className="max-w-md text-[12.5px] text-[#6e6e77]">
            {t(
              'quibo.shell.needsYou.emptyHint',
              'When an agent asks a question, opens a spec for approval, or waits for a merge gate, it will appear here.'
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {approvals.map((item) => {
            const ticket = snapshot?.tickets.find((candidate) => candidate.id === item.ticketId)
            const isExpanded = expandedId === item.id
            return (
              <div
                key={item.id}
                className="flex flex-col gap-2.5 rounded-[10px] border border-[#232327] bg-[#131316] p-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#ececef]">
                      <span className="size-2 shrink-0 rounded-full bg-[#f59e0b]" />
                      <span className="font-mono text-[12px] text-[#6e6e77]">{item.cardId}</span>
                      <span className="truncate">{item.ticketTitle}</span>
                    </div>
                    <p className="mt-1 text-[12.5px] text-[#a1a1aa]">{item.summary}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : item.id)}
                      className="rounded-md border border-[#2f2f36] bg-[#1c1c20] px-2.5 py-1.5 text-[12px] font-medium text-[#ececef] hover:bg-[#222226]"
                    >
                      {isExpanded
                        ? t('quibo.shell.needsYou.hideDetails', 'Hide details')
                        : t('quibo.shell.review', 'Review')}
                    </button>
                    {item.canDecide ? (
                      <>
                        <button
                          type="button"
                          disabled={busyActionId === item.id}
                          onClick={() => onDecide(item.id, 'rejected')}
                          className="rounded-md border border-[#2f2f36] bg-[#1c1c20] px-2.5 py-1.5 text-[12px] font-medium text-[#a1a1aa] hover:text-[#ececef] disabled:opacity-50"
                        >
                          {t('quibo.shell.needsYou.reject', 'Reject')}
                        </button>
                        <button
                          type="button"
                          disabled={busyActionId === item.id}
                          onClick={() => onDecide(item.id, 'approved')}
                          className="rounded-md bg-[#ececef] px-3 py-1.5 text-[12px] font-semibold text-[#0b0b0c] hover:opacity-90 disabled:opacity-50"
                        >
                          {busyActionId === item.id
                            ? t('quibo.shell.saving', 'Saving…')
                            : t('quibo.shell.approve', 'Approve')}
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
                {isExpanded && ticket?.body ? (
                  <pre className="max-h-60 overflow-y-auto scrollbar-sleek rounded-md border border-[#1c1c20] bg-[#101012] p-3 font-mono text-[11.5px] whitespace-pre-wrap text-[#a1a1aa]">
                    {ticket.body}
                  </pre>
                ) : null}
              </div>
            )
          })}

          {gateTickets.map((ticket) => {
            const isExpanded = expandedId === ticket.id
            return (
              <div
                key={ticket.id}
                className="flex flex-col gap-2.5 rounded-[10px] border border-[#232327] bg-[#131316] p-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#ececef]">
                      <span className="size-2 shrink-0 rounded-full bg-[#f59e0b]" />
                      <span className="font-mono text-[12px] text-[#6e6e77]">{ticket.cardId}</span>
                      <span className="truncate">{ticket.title}</span>
                    </div>
                    <p className="mt-1 text-[12.5px] text-[#a1a1aa]">
                      {ticket.reason ||
                        t(
                          'quibo.shell.needsYou.waitingOnGate',
                          'Waiting on human gate ({{status}})',
                          { status: ticket.status }
                        )}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : ticket.id)}
                      className="rounded-md border border-[#2f2f36] bg-[#1c1c20] px-2.5 py-1.5 text-[12px] font-medium text-[#ececef] hover:bg-[#222226]"
                    >
                      {isExpanded
                        ? t('quibo.shell.needsYou.hideSpec', 'Hide spec')
                        : t('quibo.shell.needsYou.viewSpec', 'View spec')}
                    </button>
                    {ticket.status === 'needs-owner' ? (
                      <button
                        type="button"
                        disabled={busyActionId === ticket.id}
                        onClick={() => onLaunchTicket(ticket.id)}
                        className="rounded-md bg-[#ececef] px-3 py-1.5 text-[12px] font-semibold text-[#0b0b0c] hover:opacity-90 disabled:opacity-50"
                      >
                        {busyActionId === ticket.id
                          ? t('quibo.shell.needsYou.launching', 'Launching…')
                          : t('quibo.shell.needsYou.resume', 'Resume')}
                      </button>
                    ) : null}
                  </div>
                </div>
                {isExpanded && ticket.body ? (
                  <pre className="max-h-60 overflow-y-auto scrollbar-sleek rounded-md border border-[#1c1c20] bg-[#101012] p-3 font-mono text-[11.5px] whitespace-pre-wrap text-[#a1a1aa]">
                    {ticket.body}
                  </pre>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
