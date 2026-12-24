import type React from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { QuiboEngineTicket } from '../../../../shared/quibo/control-room-types'
import type {
  QuiboExternalPhase,
  QuiboExternalPullRequest
} from '../../../../shared/quibo/external-ticket-schema'
import { externalWork, type QuiboExternalWork } from './quibo-external-ticket'
import { checkedHttpsUrl } from './quibo-https-url'
import { ciCell, mergedCell, reviewCell } from './QuiboPipelineRow'
import { QuiboTicketNote } from './QuiboTicketSection'

export function externalPhaseLabel(phase: QuiboExternalPhase, t: Translate): string {
  switch (phase) {
    case 'queued':
      return t('quibo.shell.factory.phaseQueued', 'Queued')
    case 'spec':
      return t('quibo.shell.factory.phaseSpec', 'Spec')
    case 'implementation':
      return t('quibo.shell.external.implementation', 'Implementation')
    case 'verification':
      return t('quibo.shell.external.verification', 'Verification')
    case 'review':
      return t('quibo.shell.factory.phaseReview', 'Review')
    case 'merge':
      return t('quibo.shell.external.merge', 'Merge')
    case 'deploy':
      return t('quibo.shell.external.deploy', 'Deploy')
    case 'done':
      return t('quibo.shell.factory.phaseDone', 'Done')
    case 'unknown':
      return t('quibo.shell.external.phaseUnknown', 'Phase not known')
  }
}

const holderLabel = (holder: string, t: Translate): string =>
  holder === 'outside'
    ? t('quibo.shell.external.outside', 'Outside')
    : t('quibo.shell.external.heldIn', 'In {{tool}}', { tool: holder })

/** Says who works on it instead of Quibo. */
export function QuiboExternalMark({
  work: { holder, phase },
  withPhase = false
}: {
  work: QuiboExternalWork
  withPhase?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = [holderLabel(holder, t), ...(withPhase ? [externalPhaseLabel(phase, t)] : [])]
  return (
    <Badge
      variant="compactOutline"
      className="shrink-0"
      title={t('quibo.shell.external.readOnly', 'Quibo only shows this ticket')}
    >
      {label.join(' · ')}
    </Badge>
  )
}

/** One line for each pull request: its state, CI and review, as far as they are known. */
export function externalPullRequestText(
  { repo, number, state, ci, review }: QuiboExternalPullRequest,
  t: Translate
): string {
  const checks = ciCell(ci, t)
  return [
    `${repo} #${number}`,
    mergedCell(state, t)?.label,
    checks && t('quibo.shell.external.ci', 'CI {{state}}', { state: checks.label.toLowerCase() }),
    reviewCell(review === 'none' ? null : review, t)?.label
  ]
    .filter(Boolean)
    .join(' · ')
}

/** What the other tool says, under the stage of a ticket that Quibo does not work on. */
export function QuiboExternalTicketDetails({
  ticket
}: {
  ticket: QuiboEngineTicket
}): React.JSX.Element | null {
  const t = useTranslate()
  const work = externalWork(ticket)
  const pullRequests = ticket.heldBy ? (ticket.external?.pullRequests ?? []) : []
  return (
    <>
      {work ? (
        <QuiboTicketNote>
          {t(
            'quibo.shell.external.note',
            '{{place}}: Quibo only shows this ticket and cannot start, approve or change it.',
            { place: holderLabel(work.holder, t) }
          )}
        </QuiboTicketNote>
      ) : null}
      {pullRequests.length > 1 ? (
        <ul
          aria-label={t('quibo.shell.external.pullRequests', 'Pull requests')}
          className="flex flex-col items-start gap-1 text-xs"
        >
          {pullRequests.map((pullRequest) => {
            const url = checkedHttpsUrl(pullRequest.url)
            const text = externalPullRequestText(pullRequest, t)
            return (
              <li key={`${pullRequest.repo}#${pullRequest.number}`}>
                {url ? (
                  <Button
                    variant="link"
                    size="inlineText"
                    onClick={() => openAppHttpLink(url, { destination: 'system' })}
                  >
                    {text}
                  </Button>
                ) : (
                  text
                )}
              </li>
            )
          })}
        </ul>
      ) : null}
    </>
  )
}
