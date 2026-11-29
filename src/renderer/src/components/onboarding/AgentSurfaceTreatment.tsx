import { Check } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentSurface } from './use-onboarding-flow-types'
import './agent-surface-treatment.css'

type AgentSurfaceTreatmentProps = {
  agentSurface: AgentSurface
  onSelect: (surface: AgentSurface) => void
  noChatAgentDetected: boolean
}

export function AgentSurfaceTreatment({
  agentSurface,
  onSelect,
  noChatAgentDetected
}: AgentSurfaceTreatmentProps): React.JSX.Element {
  const t = useTranslate()
  const options = [
    {
      value: 'chat',
      label: t('components.onboarding.agentSurface.chat.shortLabel', 'Chat'),
      description: t(
        'components.onboarding.agentSurface.chat.shortDescription',
        'Rendered messages and diffs'
      )
    },
    {
      value: 'terminal',
      label: t('components.onboarding.agentSurface.terminal.label', 'Terminal'),
      description: t(
        'components.onboarding.agentSurface.terminal.shortDescription',
        'Each agent’s own CLI'
      )
    }
  ] as const

  return (
    <div className="space-y-3 p-1">
      <RadioGroup
        aria-label={t('components.onboarding.flow.stepTooltip.agentSurface', 'Chat or Terminal')}
        value={agentSurface}
        onValueChange={(value) => {
          if (value === 'chat' || value === 'terminal') {
            onSelect(value)
          }
        }}
        className="grid-cols-2 gap-3 sm:gap-4"
        tabIndex={-1}
      >
        {/* Keep both cards in the Tab order while the radio group handles arrow keys. */}
        {options.map(({ value, label, description }) => (
          <RadioGroupItem
            key={value}
            value={value}
            tabIndex={0}
            variant="media"
            className="agent-surface-treatment-card min-w-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <span className="agent-surface-treatment-well block w-full" aria-hidden="true">
              <span className="agent-surface-treatment-shot" data-surface={value} />
            </span>
            <span className="flex w-full items-start gap-2 px-3 py-3 sm:px-4">
              <span className="grid min-w-0 gap-0.5">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
                  {label}
                  {value === 'chat' && (
                    <Badge variant="secondary" className="px-1.5 text-2xs text-muted-foreground">
                      {t('components.onboarding.agentSurface.chat.recommended', 'Recommended')}
                    </Badge>
                  )}
                </span>
                <span className="text-xs leading-relaxed text-muted-foreground">{description}</span>
              </span>
              <span
                aria-hidden="true"
                className="mt-0.5 ml-auto grid size-4 shrink-0 place-items-center rounded-full border border-input group-data-[state=checked]:border-foreground group-data-[state=checked]:bg-foreground group-data-[state=checked]:text-background"
              >
                {agentSurface === value && <Check className="size-2.5" strokeWidth={3.5} />}
              </span>
            </span>
          </RadioGroupItem>
        ))}
      </RadioGroup>
      {noChatAgentDetected && (
        <p className="text-xs text-status-warning-text">
          {t(
            'components.onboarding.agentSurface.chat.noneDetected',
            'None of your detected agents work in Chat UI.'
          )}
        </p>
      )}
    </div>
  )
}
