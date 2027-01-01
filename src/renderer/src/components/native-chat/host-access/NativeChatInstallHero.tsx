import { Check, Download, ExternalLink } from 'lucide-react'
import { useManagedRuntimeInstallCard } from '@/components/managed-runtime/use-managed-runtime-install-card'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Progress } from '@/components/ui/progress'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  NativeChatInstallSlotInstall,
  NativeChatInstallSlotShown
} from './NativeChatInstallSlot'
import { NativeChatInstallTile } from './NativeChatInstallTile'
import type { NativeChatInstallCard } from './native-chat-terminal-install-card'

/** Keep the disabled composer below installation so completing setup does not move the input. */
export function NativeChatInstallHero(props: {
  slot: NativeChatInstallSlotShown
  agentLabel: string
}): React.JSX.Element {
  const { slot, agentLabel } = props
  return slot.kind === 'install' ? (
    <ManagedInstallHero slot={slot} agentLabel={agentLabel} />
  ) : (
    <InstallHero agent={slot.agent} agentLabel={agentLabel} {...slot.install} refusal={null} />
  )
}

function ManagedInstallHero(props: {
  slot: NativeChatInstallSlotInstall
  agentLabel: string
}): React.JSX.Element {
  const { slot, agentLabel } = props
  const { card, pending, refusal, act } = useManagedRuntimeInstallCard(
    slot.observation,
    slot.state,
    agentLabel,
    'hero'
  )
  const { agent } = slot.observation.subject
  return (
    <InstallHero
      {...{ agent, agentLabel, card, pending, refusal }}
      onAct={() => card.action && act(card.action)}
    />
  )
}

function InstallHero(props: {
  agent: string
  agentLabel: string
  card: NativeChatInstallCard
  pending: boolean
  refusal: string | null
  onAct: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { agentLabel, card, pending, refusal, onAct } = props
  const { action, progress, steps } = card
  return (
    <div
      data-native-chat-install="hero"
      className="flex h-full w-full flex-col items-center justify-center p-6 text-center"
    >
      <div className="flex w-full max-w-sm flex-col items-center">
        <NativeChatInstallTile agent={props.agent} failed={card.tone === 'failed'} large />
        <h2 className="mt-4 text-sm font-semibold text-chat-foreground-strong">{card.title}</h2>
        {card.detail ? (
          <p className="mt-1.5 text-balance text-sm text-chat-foreground-faint">{card.detail}</p>
        ) : null}
        {progress ? (
          <div className="mt-3 w-full">
            <Progress
              value={progress.percent ?? 100}
              className="h-1.5"
              aria-label={t('components.managed-runtime.progress', '{{agent}} download', {
                agent: agentLabel
              })}
            />
            <div
              role="status"
              aria-live="polite"
              className="mt-2 flex justify-between text-xs text-chat-foreground-faint tabular-nums"
            >
              <span>{progress.detail}</span>
              <span>{progress.percentText}</span>
            </div>
          </div>
        ) : null}
        {card.tone === 'running' && !progress ? (
          <span className="mt-3 flex text-chat-foreground-strong">
            <LoadingSpinner className="size-4" />
          </span>
        ) : null}
        {steps ? (
          <ol className="mt-3 mb-3 flex justify-center gap-4 text-xs">
            {steps.map((step) => (
              <li
                key={step.label}
                aria-current={step.state === 'current' ? 'step' : undefined}
                className={cn(
                  'flex items-center gap-1.5',
                  step.state === 'current'
                    ? 'font-medium text-chat-foreground-strong'
                    : 'text-chat-foreground-faint'
                )}
              >
                {step.state === 'done' ? (
                  <Check className="size-3" />
                ) : (
                  <span
                    className={cn(
                      'size-1.5 rounded-full bg-current',
                      step.state === 'current' ? 'opacity-100' : 'opacity-40'
                    )}
                  />
                )}
                {step.label}
              </li>
            ))}
          </ol>
        ) : null}
        {action ? (
          <Button
            variant={action.kind === 'cancel' ? 'ghost' : 'default'}
            className={action.kind === 'cancel' ? 'mt-1' : 'mt-5'}
            disabled={pending}
            onClick={onAct}
          >
            {action.kind === 'install' ? <Download /> : null}
            {action.kind === 'website' ? <ExternalLink /> : null}
            {action.label}
          </Button>
        ) : null}
        {card.hint ? <p className="mt-3 text-xs text-chat-foreground-faint">{card.hint}</p> : null}
        {refusal ? (
          <p role="alert" className="mt-3 break-words text-xs text-destructive">
            {refusal}
          </p>
        ) : null}
      </div>
    </div>
  )
}
