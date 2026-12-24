import type React from 'react'
import { useState } from 'react'
import { buttonVariants } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { QuiboLaunchTicketButton } from './QuiboLaunchTicketButton'
import { QuiboRejectNote } from './QuiboRejectNote'
import { QuiboSourceActionButton } from './QuiboSourceActionButton'
import { QuiboTicketNote, QuiboTicketSection } from './QuiboTicketSection'
import type { QuiboSourcedApproval, QuiboSourcedTicket } from './quibo-work-items'
import type { QuiboDrawerTicket } from './use-quibo-drawer-ticket'
import type { QuiboShellState } from './use-quibo-shell-state'

type ActionState = Pick<
  QuiboShellState,
  'busyActionId' | 'actionNotice' | 'decideApproval' | 'launchTicket'
>

const primary = cn(buttonVariants({ size: 'xs' }), 'h-7')
const quiet = cn(buttonVariants({ variant: 'outline', size: 'xs' }), 'h-7')

function Approval({
  approval,
  busy,
  onDecide
}: {
  approval: QuiboSourcedApproval
  busy: boolean
  onDecide: (decision: 'approved' | 'rejected', note?: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [rejecting, setRejecting] = useState(false)
  return (
    <div data-testid="quibo-drawer-approval" className="flex flex-col gap-2">
      <p className="text-sm break-words">{approval.summary}</p>
      {approval.canDecide ? (
        <div className="flex flex-wrap gap-2">
          <QuiboSourceActionButton
            source={approval.source}
            disabled={busy}
            className={primary}
            onClick={() => onDecide('approved')}
          >
            {busy ? t('quibo.shell.saving', 'Saving…') : t('quibo.shell.approve', 'Approve')}
          </QuiboSourceActionButton>
          <QuiboSourceActionButton
            source={approval.source}
            disabled={busy}
            aria-expanded={rejecting}
            className={quiet}
            onClick={() => setRejecting(!rejecting)}
          >
            {t('quibo.shell.needsYou.reject', 'Reject')}
          </QuiboSourceActionButton>
        </div>
      ) : (
        <QuiboTicketNote>
          {t(
            'quibo.shell.drawer.cannotDecide',
            'This computer’s engine token may not decide this approval.'
          )}
        </QuiboTicketNote>
      )}
      {approval.canDecide && rejecting ? (
        <QuiboRejectNote
          disabled={busy}
          onReject={(note) => onDecide('rejected', note)}
          onCancel={() => setRejecting(false)}
        />
      ) : null}
    </div>
  )
}

export function QuiboStartButton({
  ticket,
  resumes = false,
  actorRole,
  state,
  tabIndex
}: {
  ticket: QuiboSourcedTicket
  resumes?: boolean
  actorRole: string | null
  state: Pick<ActionState, 'busyActionId' | 'launchTicket'>
  tabIndex?: number
}): React.JSX.Element {
  const t = useTranslate()
  const busy = state.busyActionId === ticket.key
  const launch = (): void => void state.launchTicket(ticket)
  if (ticket.source && !resumes) {
    return (
      <QuiboLaunchTicketButton
        ticket={ticket}
        actorRole={actorRole}
        busyActionId={busy ? ticket.id : state.busyActionId}
        onLaunch={launch}
        tabIndex={tabIndex}
      />
    )
  }
  return (
    <QuiboSourceActionButton
      source={ticket.source}
      disabled={busy}
      className={primary}
      onClick={launch}
      tabIndex={tabIndex}
    >
      {busy
        ? t('quibo.shell.needsYou.launching', 'Launching…')
        : resumes
          ? t('quibo.shell.needsYou.resume', 'Resume')
          : t('quibo.shell.tasks.launch', 'Launch')}
    </QuiboSourceActionButton>
  )
}

/** Everything a person can decide or start on this ticket. */
export function QuiboTicketActions({
  detail,
  state,
  children
}: {
  detail: QuiboDrawerTicket
  state: ActionState
  /** More buttons, next to Launch or Resume. */
  children?: React.ReactNode
}): React.JSX.Element | null {
  const t = useTranslate()
  const { ticket, approvals, approvalsRead, waitsAtGate, computer } = detail
  // An action's answer belongs to its own ticket, and the shell keeps the last one.
  const [acted, setActed] = useState(false)
  const tracked: ActionState = {
    ...state,
    launchTicket: (item) => {
      setActed(true)
      return state.launchTicket(item)
    }
  }
  const waits = ticket?.status === 'needs-owner' || ticket?.status === 'needs-approval'
  const finished = ticket?.status === 'done' || ticket?.status === 'cancelled'
  const working = ticket?.status === 'running' || ticket?.status === 'stopping'
  const resumes = ticket?.status === 'needs-owner' && waitsAtGate
  const starts = ticket !== null && !ticket.heldBy && !finished && !working && (!waits || resumes)
  return (
    <>
      {acted && state.actionNotice ? (
        <p
          role="status"
          className="mx-4 mb-3 rounded-md border border-border bg-card px-3 py-2 text-xs break-words"
        >
          {state.actionNotice}
        </p>
      ) : null}
      {starts || children ? (
        <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
          {starts ? (
            <QuiboStartButton
              ticket={ticket}
              resumes={resumes}
              actorRole={computer?.snapshot?.actorRole ?? null}
              state={tracked}
            />
          ) : null}
          {children}
        </div>
      ) : null}
      {ticket && (ticket.status === 'needs-approval' || approvals.length > 0) ? (
        <QuiboTicketSection id="needs-you" title={t('quibo.shell.nav.needsYou', 'Needs you')}>
          {ticket.reason && ticket.status !== 'needs-owner' ? (
            <p className="text-sm break-words">{ticket.reason}</p>
          ) : null}
          {approvals.map((approval) => (
            <Approval
              key={approval.key}
              approval={approval}
              busy={state.busyActionId === approval.key}
              onDecide={(decision, note) => {
                setActed(true)
                void state.decideApproval(approval, decision, note)
              }}
            />
          ))}
          {approvals.length > 0 ? null : !approvalsRead && ticket.status === 'needs-approval' ? (
            <QuiboTicketNote>
              {t('quibo.shell.drawer.approvalUnknown', 'Its approval could not be read.')}
            </QuiboTicketNote>
          ) : ticket.reason ? null : (
            <QuiboTicketNote>
              {t('quibo.shell.bell.needsOwner', 'Waiting for a person')}
            </QuiboTicketNote>
          )}
        </QuiboTicketSection>
      ) : null}
    </>
  )
}
