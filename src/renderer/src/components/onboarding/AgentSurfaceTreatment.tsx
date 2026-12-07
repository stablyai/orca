import { Check } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import * as RadioGroupPrimitive from 'radix-ui/radio-group'
import { RadioGroupItemSlot } from '@/components/ui/radio-group'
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
    <div className="space-y-3">
      {/* A radio group: one Tab stop and arrow keys, like the control step's cards. The primitive root
          keeps this page's own grid spacing. */}
      <RadioGroupPrimitive.Root
        value={agentSurface}
        onValueChange={(value) => {
          if (value === 'chat' || value === 'terminal') {
            onSelect(value)
          }
        }}
        aria-label={t('components.onboarding.flow.stepTooltip.agentSurface', 'Chat or Terminal')}
        className="grid grid-cols-2 gap-3 sm:gap-4"
      >
        {options.map(({ value, label, description }) => (
          <RadioGroupItemSlot key={value} value={value}>
            <button
              type="button"
              data-agent-surface-card
              // Why: Radix skips onValueChange for the checked card, but a replay's click on it still
              // picks that surface (Chat then selects a Chat agent).
              onClick={() => {
                if (value === agentSurface) {
                  onSelect(value)
                }
              }}
              className="group flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-xl border border-border bg-card text-left text-card-foreground outline-none hover:border-foreground/30 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:border-ring"
            >
              <span data-agent-surface-preview className="block w-full" aria-hidden="true">
                <span data-agent-surface-shot={value} />
              </span>
              <span className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 px-3 py-3 sm:px-4">
                <span className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
                  {label}
                  {value === 'chat' && (
                    <Badge variant="secondary">
                      {t('components.onboarding.agentSurface.chat.recommended', 'Recommended')}
                    </Badge>
                  )}
                </span>
                <span
                  aria-hidden="true"
                  className="grid size-4 place-items-center rounded-full border border-input group-aria-checked:border-foreground group-aria-checked:bg-foreground group-aria-checked:text-background"
                >
                  {agentSurface === value && <Check className="size-2.5" strokeWidth={3.5} />}
                </span>
                <span className="col-span-full text-xs leading-relaxed font-normal text-muted-foreground">
                  {description}
                </span>
              </span>
            </button>
          </RadioGroupItemSlot>
        ))}
      </RadioGroupPrimitive.Root>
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
