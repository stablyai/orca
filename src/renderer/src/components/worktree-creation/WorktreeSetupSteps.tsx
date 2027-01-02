import React from 'react'
import { Circle, CircleCheck, CircleX, Hourglass, Link2, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse, CollapsePresence } from '@/components/ui/collapse'
import { SpinnerFrame } from '@/components/ui/LoadingSpinner'
import { Progress } from '@/components/ui/progress'
import { TextSweep } from '@/components/ui/text-sweep'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getComposerWorkspaceSetupLabels } from '../new-workspace/setup/workspace-setup-composer-copy'
import { formatElapsedTime } from './worktree-creation-clock'
import type { WorktreeSetupStep, WorktreeSetupStepId } from './worktree-setup-steps'

function stepLabel(id: WorktreeSetupStepId, agentLabel: string, t: Translate = translate): string {
  switch (id) {
    case 'prepare':
      return t('auto.components.worktree.creation.WorktreeSetupSteps.prepare', 'Prepare workspace')
    case 'fetch':
      return t('auto.components.worktree.creation.WorktreeSetupSteps.fetch', 'Fetch base branch')
    case 'create':
      return t('auto.components.worktree.creation.WorktreeSetupSteps.create', 'Create worktree')
    case 'setup':
      return t('auto.components.worktree.creation.WorktreeSetupSteps.setup', 'Set up workspace')
    case 'start-agent':
      return t(
        'auto.components.worktree.creation.WorktreeSetupSteps.startAgent',
        'Start {{agent}}',
        { agent: agentLabel }
      )
  }
}

// One check icon spans pending to done, so its ring and tick transition on a state change but never on mount.
export function StepIcon({ state }: { state: WorktreeSetupStep['state'] }): React.JSX.Element {
  if (state === 'failed') {
    return <CircleX aria-hidden className="size-3.5 shrink-0 text-destructive" />
  }
  return (
    <span aria-hidden className="relative block size-3.5 shrink-0 text-muted-foreground">
      <CircleCheck
        className={cn(
          'block size-full [&>circle]:transition-opacity [&>circle]:duration-300 motion-reduce:[&>circle]:transition-none',
          '[&>path]:transition-[stroke-dashoffset,opacity] [&>path]:ease-out [&>path]:[stroke-dasharray:9] motion-reduce:[&>path]:transition-none',
          state === 'done'
            ? '[&>path]:delay-150 [&>path]:duration-300'
            : '[&>path]:opacity-0 [&>path]:duration-0 [&>path]:[stroke-dashoffset:9]',
          state === 'pending' && '[&>circle]:opacity-60',
          state === 'running' && '[&>circle]:opacity-25 motion-reduce:[&>circle]:opacity-0'
        )}
      />
      {state === 'running' ? (
        <>
          <SpinnerFrame className="absolute inset-0 motion-reduce:hidden">
            <Circle className="block size-full [stroke-dasharray:18_45]" />
          </SpinnerFrame>
          <Hourglass className="absolute inset-0 size-full motion-safe:hidden" />
        </>
      ) : null}
    </span>
  )
}

/** The worktree's setup checklist under a pending chat's first message, with Retry/Dismiss once it fails. */
export function WorktreeSetupSteps({
  steps,
  agentLabel,
  error,
  errorHelp,
  onRetry,
  onRepair,
  onSkipSetup,
  onDismiss
}: {
  steps: readonly WorktreeSetupStep[]
  agentLabel: string
  /** Set once creation failed; the card then says why. */
  error: string | null
  errorHelp?: string
  /** Absent when the workspace may already exist. */
  onRetry?: () => void
  /** Set when the host refused this computer: Re-pair takes Retry's place. */
  onRepair?: () => void
  /** Set when the host refused for a missing Run/Skip. */
  onSkipSetup?: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const progressId = React.useId()
  return (
    <div className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 motion-safe:duration-300">
      <ol className="flex flex-col">
        {steps.map((step, index) => {
          const label = stepLabel(step.id, agentLabel, t)
          const stepProgressId = `${progressId}-${step.id}`
          return (
            <li key={step.id} className="relative flex flex-col py-1">
              {index < steps.length - 1 ? (
                <span
                  aria-hidden
                  className="absolute top-5.75 -bottom-1.25 start-[calc(var(--spacing)*1.75-0.5px)] w-px bg-border"
                >
                  <span
                    className={cn(
                      'block size-full origin-top bg-muted-foreground/50 transition-transform duration-500 ease-out motion-reduce:transition-none',
                      step.state !== 'done' && 'scale-y-0'
                    )}
                  />
                </span>
              ) : null}
              <div className="flex items-center gap-2">
                <StepIcon state={step.state} />
                <span
                  id={step.percent !== null ? stepProgressId : undefined}
                  className={cn(
                    'min-w-0 flex-1 truncate transition-colors duration-300',
                    (step.state === 'pending' || step.state === 'running') &&
                      'text-muted-foreground',
                    step.state === 'failed' && 'text-destructive'
                  )}
                >
                  {step.state === 'running' ? <TextSweep text={label} /> : label}
                </span>
                {step.percent !== null ? (
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {step.percent}%
                  </span>
                ) : null}
                {step.elapsedMs !== null ? (
                  <span className="min-w-12 whitespace-nowrap text-right text-xs tabular-nums text-muted-foreground motion-safe:animate-in motion-safe:fade-in motion-safe:duration-300">
                    {formatElapsedTime(step.elapsedMs, t)}
                  </span>
                ) : null}
              </div>
              <Collapse open={step.percent !== null}>
                <div className="pt-1">
                  <Progress
                    value={step.percent ?? 0}
                    aria-labelledby={stepProgressId}
                    className="ml-5.5 h-1 w-auto"
                  />
                </div>
              </Collapse>
            </li>
          )
        })}
      </ol>
      <CollapsePresence value={error}>
        {(message) => (
          <div className="mt-1 flex flex-col gap-2 border-t border-border pt-2">
            <p aria-live="polite" className="break-words text-xs text-muted-foreground">
              {message}
            </p>
            {errorHelp ? (
              <p className="break-words text-xs text-muted-foreground">{errorHelp}</p>
            ) : null}
            <div className="flex items-center gap-1.5">
              {onSkipSetup ? (
                <Button type="button" variant="outline" size="xs" onClick={onSkipSetup}>
                  {getComposerWorkspaceSetupLabels(t).kinds.setup.skipButtonLabel}
                </Button>
              ) : null}
              {onRepair ? (
                <Button type="button" variant="outline" size="xs" onClick={onRepair}>
                  <Link2 />
                  {t('auto.components.sidebar.HostSectionHeaderMenu.repair', 'Re-pair…')}
                </Button>
              ) : onRetry ? (
                <Button type="button" variant="outline" size="xs" onClick={onRetry}>
                  <RotateCcw />
                  {t('auto.components.worktree.creation.WorktreeCreationPanel.34dd5ee38b', 'Retry')}
                </Button>
              ) : null}
              <Button type="button" variant="ghost" size="xs" onClick={onDismiss}>
                {t('auto.components.worktree.creation.WorktreeCreationPanel.dabd226118', 'Dismiss')}
              </Button>
            </div>
          </div>
        )}
      </CollapsePresence>
    </div>
  )
}
