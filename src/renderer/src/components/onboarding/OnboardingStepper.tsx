import { useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { stepTooltipLabels } from './onboarding-step-copy'
import type { STEPS } from './use-onboarding-flow-types'

type OnboardingStepperProps = {
  /** The reachable steps, with each one's index in STEPS. */
  progressSteps: readonly { step: (typeof STEPS)[number]; index: number }[]
  stepIndex: number
  progressStepIndex: number
  /** The treatment's Chat or Terminal page: bars only, with no tooltips or count. */
  bare: boolean
  onJump: (stepIndex: number) => void
}

/** The onboarding progress bars; each one jumps to its step. */
export function OnboardingStepper({
  progressSteps,
  stepIndex,
  progressStepIndex,
  bare,
  onJump
}: OnboardingStepperProps): React.JSX.Element {
  const t = useTranslate()
  // Controlled, so a bare bar's tooltip never opens and never points aria-describedby at missing content.
  const [openStepId, setOpenStepId] = useState<string | null>(null)
  return (
    <>
      {progressSteps.map(({ step, index: realStepIndex }, progressIdx) => {
        const isActive = realStepIndex === stepIndex
        const isDone = realStepIndex < stepIndex
        const stepTooltipLabel = stepTooltipLabels[step.id].value
        // One shape on every page: swapping in a bare button would remount the focused bar.
        return (
          <Tooltip
            key={step.id}
            open={!bare && openStepId === step.id}
            onOpenChange={(open) =>
              setOpenStepId((current) => (open ? step.id : current === step.id ? null : current))
            }
          >
            <TooltipTrigger asChild>
              <button
                type="button"
                className={cn(
                  // Expand the invisible hit area while keeping the stepper bars 4px tall.
                  'relative h-1 rounded-full outline-none transition-all duration-300 before:absolute before:-inset-y-2 before:-inset-x-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card',
                  isActive
                    ? 'w-10 bg-foreground'
                    : isDone
                      ? 'w-6 bg-muted-foreground/70 hover:bg-foreground/80'
                      : 'w-6 bg-muted-foreground/25 hover:bg-muted-foreground/45'
                )}
                aria-label={t(
                  'auto.components.onboarding.OnboardingFlow.adaa0aa627',
                  'Go to onboarding step {{value0}}: {{value1}}',
                  { value0: progressIdx + 1, value1: stepTooltipLabel }
                )}
                aria-current={isActive ? 'step' : undefined}
                onClick={() => onJump(realStepIndex)}
              />
            </TooltipTrigger>
            {bare ? null : (
              <TooltipContent side="top" sideOffset={8} style={{ zIndex: 110 }}>
                {stepTooltipLabel}
              </TooltipContent>
            )}
          </Tooltip>
        )
      })}
      {!bare && (
        <span className="ml-3 text-xs font-medium text-muted-foreground">
          {t('auto.components.onboarding.OnboardingFlow.stepOfTotal', '{{current}} of {{total}}', {
            current: progressStepIndex + 1,
            total: progressSteps.length
          })}
        </span>
      )}
    </>
  )
}
