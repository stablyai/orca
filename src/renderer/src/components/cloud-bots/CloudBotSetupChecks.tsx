// A cloud bot's setup checks, as the server ran them: one row per step with what it found and the
// fix it suggests. Running checks name their step, since a full pass takes a while.
import React from 'react'
import { CircleCheck, CircleDashed, CircleMinus, CircleX, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type * as z from 'zod'
import type { GetSetupChecksResponse } from '../../../../shared/cloud-bots/cloud-bots-wire'

type SetupChecks = z.infer<typeof GetSetupChecksResponse>
type Step = SetupChecks['steps'][number]
type SetupStepId = Exclude<Step['id'], 'unknown'>

function isKnownStep(id: Step['id']): id is SetupStepId {
  return id !== 'unknown'
}

export function cloudBotSetupStepLabel(id: Step['id'], t: Translate): string {
  switch (id) {
    case 'repo_access':
      return t('cloudBots.setup.repoAccess', 'Repository access')
    case 'exact_ref':
      return t('cloudBots.setup.exactRef', 'Base branch')
    case 'environment':
      return t('cloudBots.setup.environment', 'Environment')
    case 'agent_login':
      return t('cloudBots.setup.agentLogin', 'Claude login')
    case 'spend_cap':
      return t('cloudBots.setup.spendCap', 'Spend limit')
    case 'connector':
      return t('cloudBots.setup.connector', 'Orca Cloud connection')
    case 'capacity':
      return t('cloudBots.setup.capacity', 'Cloud machines')
    case 'approval_check':
      return t('cloudBots.setup.approvalCheck', 'Different-approver check')
    case 'ci_isolation':
      return t('cloudBots.setup.ciIsolation', 'CI on bot PRs')
    case 'merge_policy':
      return t('cloudBots.setup.mergePolicy', 'Merge when checks pass')
    case 'unknown':
      return t('cloudBots.setup.other', 'Other check')
  }
}

function StepIcon({ state }: { state: Step['state'] }): React.JSX.Element {
  switch (state) {
    case 'passed':
      return <CircleCheck className="size-3.5 text-status-success" />
    case 'failed':
      return <CircleX className="size-3.5 text-destructive" />
    case 'running':
      return (
        <Loader2 className="size-3.5 animate-spin text-muted-foreground motion-reduce:animate-none" />
      )
    case 'skipped':
      return <CircleMinus className="size-3.5 text-muted-foreground" />
    case 'pending':
    case 'unknown':
      return <CircleDashed className="size-3.5 text-muted-foreground" />
  }
}

export function CloudBotSetupChecks({
  checks,
  onRerun,
  rerunning
}: {
  checks: SetupChecks
  /** Runs the failed, retryable steps again. */
  onRerun?: (steps: SetupStepId[]) => void
  rerunning?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const retryable = checks.steps.filter((step) => step.state === 'failed' && step.retryable)
  return (
    <div className="space-y-2">
      <ul className="space-y-2">
        {checks.steps.map((step) => (
          <li key={step.id} className="flex items-start gap-2.5">
            <span aria-hidden className="mt-0.5 shrink-0">
              <StepIcon state={step.state} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm">{cloudBotSetupStepLabel(step.id, t)}</span>
              {step.output ? (
                <span className="block text-xs break-words text-muted-foreground">
                  {step.output}
                </span>
              ) : null}
              {step.state === 'failed' && step.fixHint ? (
                <span className="block text-xs break-words">{step.fixHint}</span>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {checks.baseline ? (
        <p className="text-xs text-muted-foreground">
          {t('cloudBots.setup.baseline', 'Checked at {{sha}}', {
            sha: checks.baseline.pinnedSha.slice(0, 7)
          })}
          {checks.baseline.toolVersions.claude
            ? ` · ${t('cloudBots.setup.claudeVersion', 'Claude Code {{version}}', {
                version: checks.baseline.toolVersions.claude
              })}`
            : ''}
          {checks.baseline.imageRevision ? ` · ${checks.baseline.imageRevision}` : ''}
        </p>
      ) : null}
      {checks.state === 'failed' && retryable.length > 0 && onRerun ? (
        <div className="flex justify-end">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={rerunning}
            onClick={() => onRerun(retryable.map((step) => step.id).filter(isKnownStep))}
          >
            {t('cloudBots.setup.rerun', 'Check again')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
