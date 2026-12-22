import type React from 'react'
import { useState } from 'react'
import { ChevronDown, ChevronRight, LoaderCircle } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { uiDateTimeFormat, uiNumberFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  QuiboActionResult,
  QuiboTicketEvaluation,
  QuiboTicketOutcome
} from '../../../../shared/quibo/control-room-types'
import { NotKnown, UsageCost } from './QuiboUsageTable'

const PERCENT: Intl.NumberFormatOptions = { style: 'percent', maximumFractionDigits: 0 }
const WHEN: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }

type Verdict = QuiboTicketEvaluation['requirements'][number]['verdict']
const VERDICTS: Record<
  Verdict,
  { label: (t: Translate) => string; variant: 'success' | 'warning' | 'destructive' | 'outline' }
> = {
  met: { label: (t) => t('quibo.shell.evals.verdictMet', 'Met'), variant: 'success' },
  partly: { label: (t) => t('quibo.shell.evals.verdictPartly', 'Partly'), variant: 'warning' },
  'not-met': {
    label: (t) => t('quibo.shell.evals.verdictNotMet', 'Not met'),
    variant: 'destructive'
  },
  'cannot-tell': { label: cannotTellLabel, variant: 'outline' }
}

function cannotTellLabel(t: Translate): string {
  return t('quibo.shell.evals.verdictCannotTell', 'Cannot tell')
}

const hasMergedPullRequest = ({ facts }: QuiboTicketOutcome): boolean =>
  facts?.prState === 'merged' && facts.prNumber !== null

export type StartEvaluation = (ticketId: string) => Promise<QuiboActionResult>

function CellText({ outcome }: { outcome: QuiboTicketOutcome }): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const { evaluation, evaluationRun: run } = outcome
  if (run?.status === 'running') {
    return (
      <>
        <LoaderCircle className="size-3 animate-spin" />
        {t('quibo.shell.evals.evaluating', 'Evaluating…')}
      </>
    )
  }
  if (evaluation) {
    return evaluation.score === null ? (
      <>{cannotTellLabel(t)}</>
    ) : (
      <>{uiNumberFormat(PERCENT, intlLocale).format(evaluation.score)}</>
    )
  }
  if (run) {
    return (
      <span className="text-status-warning-text">
        {run.status === 'failed'
          ? t('quibo.shell.evals.failed', 'Failed')
          : t('quibo.shell.evals.overBudget', 'Over budget')}
      </span>
    )
  }
  return evaluation === undefined || !hasMergedPullRequest(outcome) ? (
    <span className="text-muted-foreground">—</span>
  ) : (
    <span className="text-muted-foreground">
      {t('quibo.shell.evals.notEvaluated', 'Not evaluated')}
    </span>
  )
}

/** The ticket's score, or why it has none. It opens and closes the details. */
export function QuiboEvaluationToggle({
  outcome,
  open,
  detailsId,
  onToggle
}: {
  outcome: QuiboTicketOutcome
  open: boolean
  detailsId: string
  onToggle: () => void
}): React.JSX.Element {
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <Button
      variant="link"
      size="inlineText"
      aria-expanded={open}
      aria-controls={open ? detailsId : undefined}
      onClick={onToggle}
    >
      <span className="flex items-center gap-1 text-xs font-normal">
        <Chevron className="size-3 text-muted-foreground" />
        <CellText outcome={outcome} />
      </span>
    </Button>
  )
}

/** Everything the agent wrote is untrusted, so it is only ever shown as plain text. */
function Result({ evaluation }: { evaluation: QuiboTicketEvaluation }): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const { requirements, score, commitSha, prNumber, model, costUsd, partial } = evaluation
  const told = requirements.filter(({ verdict }) => verdict !== 'cannot-tell').length
  return (
    <>
      <p className="text-sm">{evaluation.summary}</p>
      <p className="text-xs text-muted-foreground">
        <span className="font-medium text-foreground tabular-nums">
          {score === null ? <NotKnown /> : uiNumberFormat(PERCENT, intlLocale).format(score)}
        </span>{' '}
        {t(
          'quibo.shell.evals.scoreCovers',
          'covers {{known}} of {{total}} requirements. Quibo works it out: met counts 1, partly 0.5 and not met 0, then the average. “Cannot tell” is left out.',
          { known: told, total: requirements.length }
        )}
      </p>
      {partial ? (
        <p className="text-xs text-status-warning-text">
          {t(
            'quibo.shell.evals.partial',
            'Partial evaluation: the ticket or its diff was too long, so the agent saw only a part of it.'
          )}
        </p>
      ) : null}
      {requirements.length > 0 ? (
        <ul className="divide-y divide-border rounded-md border border-border">
          {requirements.map(({ requirement, verdict, evidence }) => (
            <li key={`${requirement}\n${evidence}`} className="flex items-start gap-3 px-3 py-2">
              <span className="w-24 shrink-0">
                <Badge variant={VERDICTS[verdict].variant}>{VERDICTS[verdict].label(t)}</Badge>
              </span>
              <div className="min-w-0 flex-1">
                <p className="break-words">{requirement}</p>
                {evidence ? (
                  <p className="mt-0.5 font-mono text-2xs break-words whitespace-pre-wrap text-muted-foreground">
                    {evidence}
                  </p>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t('quibo.shell.evals.noRequirements', 'The agent found no requirements in this ticket.')}
        </p>
      )}
      <dl className="flex flex-wrap gap-x-6 gap-y-1 text-2xs text-muted-foreground">
        {[
          [
            t('quibo.shell.evals.commit', 'Commit'),
            <span key="commit" className="font-mono" title={commitSha}>
              {commitSha.slice(0, 7)} (#{prNumber})
            </span>
          ],
          [t('quibo.shell.costs.byModel', 'Model'), model ?? <NotKnown key="model" />],
          [
            t('quibo.shell.evals.evaluationCost', 'Evaluation cost (USD)'),
            <UsageCost key="cost" usage={{ cost: costUsd, unknownSessions: 0 }} />
          ],
          [
            t('quibo.shell.evals.evaluatedAt', 'Evaluated'),
            uiDateTimeFormat(WHEN, intlLocale).format(new Date(evaluation.evaluatedAt))
          ]
        ].map(([label, value]) => (
          <div key={String(label)} className="flex gap-1.5">
            <dt>{label}</dt>
            <dd className="text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
    </>
  )
}

/** One ticket's evaluation, what became of the last attempt, and the button for a new one. */
export function QuiboEvaluationDetails({
  outcome,
  mayStart,
  onStart
}: {
  outcome: QuiboTicketOutcome
  /** False when this computer's engine token is not that of a person who may change tickets. */
  mayStart: boolean
  onStart: StartEvaluation
}): React.JSX.Element {
  const t = useTranslate()
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { evaluation, evaluationRun: run } = outcome
  const running = run?.status === 'running'

  const start = async (): Promise<void> => {
    setStarting(true)
    setError(null)
    const result = await onStart(outcome.ticketId).catch((): QuiboActionResult => ({ ok: false }))
    setStarting(false)
    if (!result.ok) {
      setError(
        result.error || t('quibo.shell.evals.startFailed', 'Could not start the evaluation.')
      )
    }
  }

  if (evaluation === undefined) {
    return (
      <p className="text-xs text-muted-foreground">
        {t(
          'quibo.shell.evals.evaluationNeedsUpdate',
          'This computer’s Quibo or its engine needs a newer version to evaluate tickets.'
        )}
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-3">
      {evaluation ? <Result evaluation={evaluation} /> : null}
      <div role="status" className="text-xs empty:hidden">
        {running ? (
          <p className="text-muted-foreground">
            {t(
              'quibo.shell.evals.runningHint',
              'An agent is comparing the ticket with its merged pull request. This can take a few minutes.'
            )}
          </p>
        ) : run ? (
          <p className="break-words text-status-warning-text">
            {run.status === 'failed'
              ? t('quibo.shell.evals.lastFailed', 'The last evaluation failed: {{reason}}', {
                  reason: run.reason
                })
              : t(
                  'quibo.shell.evals.lastOverBudget',
                  'The last evaluation did not start. {{reason}}',
                  {
                    reason: run.reason
                  }
                )}
          </p>
        ) : null}
        {error ? <p className="break-words text-status-warning-text">{error}</p> : null}
      </div>
      {!hasMergedPullRequest(outcome) ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.evals.noMergedPullRequest',
            'Quibo knows of no merged pull request for this ticket, so it cannot be evaluated.'
          )}
        </p>
      ) : !mayStart ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.evals.personOnly',
            'Only a person who may change tickets can start an evaluation, and this computer is not signed in to the engine as one.'
          )}
        </p>
      ) : running ? null : (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="xs" variant="outline" disabled={starting} onClick={() => void start()}>
            {starting ? <LoaderCircle className="animate-spin" /> : null}
            {evaluation
              ? t('quibo.shell.evals.evaluateAgain', 'Evaluate again')
              : t('quibo.shell.evals.evaluate', 'Evaluate')}
          </Button>
          <span className="text-2xs text-muted-foreground">
            {t(
              'quibo.shell.evals.paidHint',
              'Runs a paid agent, within the engine’s evaluation budget.'
            )}
          </span>
        </div>
      )}
    </div>
  )
}
