import type { ReactElement } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { canSubmitGateDecision, type NeedsYouOrcaGate } from './orca-view-model'

export type QuiboNeedsYouOrcaCardProps = {
  readonly gate: NeedsYouOrcaGate
  readonly isOwner: boolean
  readonly signedApprovalId?: string | null
  readonly onDecision?: (decision: 'approve' | 'reject') => void
}

export function QuiboNeedsYouOrcaCard(props: QuiboNeedsYouOrcaCardProps): ReactElement {
  const t = useTranslate()
  const canAct = canSubmitGateDecision({
    isOwner: props.isOwner,
    signedApprovalId: props.signedApprovalId
  })

  return (
    <article data-gate-id={props.gate.gateId} data-gate-kind={props.gate.kind}>
      <header>
        <span>
          {t('quibo.shell.orca.gate.title', 'Needs you · {{kind}}', {
            kind: props.gate.kind.toUpperCase()
          })}
        </span>
        <span>
          {props.gate.slackMirrorEnabled
            ? t('quibo.shell.orca.gate.slackOn', 'Slack Socket Mode: ON')
            : t('quibo.shell.orca.gate.slackOff', 'Slack Socket Mode: OFF (in-app only)')}
        </span>
      </header>
      <h4>
        {props.gate.ticketKey}: {props.gate.summary}
      </h4>
      <footer>
        <button type="button" disabled={!canAct} onClick={() => props.onDecision?.('approve')}>
          {t('quibo.shell.orca.gate.approve', 'Approve ({{kind}})', { kind: props.gate.kind })}
        </button>
        <button type="button" disabled={!canAct} onClick={() => props.onDecision?.('reject')}>
          {t('quibo.shell.orca.gate.reject', 'Reject')}
        </button>
      </footer>
    </article>
  )
}
