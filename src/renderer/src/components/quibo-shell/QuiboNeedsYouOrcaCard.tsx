import type { ReactElement } from 'react'
import { canSubmitGateDecision, type NeedsYouOrcaGate } from './orca-view-model'

export type QuiboNeedsYouOrcaCardProps = {
  readonly gate: NeedsYouOrcaGate
  readonly isOwner: boolean
  readonly signedApprovalId?: string | null
  readonly onDecision?: (decision: 'approve' | 'reject') => void
}

export function QuiboNeedsYouOrcaCard(props: QuiboNeedsYouOrcaCardProps): ReactElement {
  const canAct = canSubmitGateDecision({
    isOwner: props.isOwner,
    signedApprovalId: props.signedApprovalId
  })

  return (
    <article data-gate-id={props.gate.gateId} data-gate-kind={props.gate.kind}>
      <header>
        <span>Needs you · {props.gate.kind.toUpperCase()}</span>
        <span>
          {props.gate.slackMirrorEnabled
            ? 'Slack Socket Mode: ON'
            : 'Slack Socket Mode: OFF (in-app only)'}
        </span>
      </header>
      <h4>
        {props.gate.ticketKey}: {props.gate.summary}
      </h4>
      <footer>
        <button
          type="button"
          disabled={!canAct}
          onClick={() => props.onDecision?.('approve')}
        >
          Approve ({props.gate.kind})
        </button>
        <button
          type="button"
          disabled={!canAct}
          onClick={() => props.onDecision?.('reject')}
        >
          Reject
        </button>
      </footer>
    </article>
  )
}
