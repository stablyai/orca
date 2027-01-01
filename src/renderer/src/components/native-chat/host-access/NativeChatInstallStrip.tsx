import { Download, ExternalLink } from 'lucide-react'
import { useManagedRuntimeInstallCard } from '@/components/managed-runtime/use-managed-runtime-install-card'
import { Button } from '@/components/ui/button'
import { CollapsePresence } from '@/components/ui/collapse'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Progress } from '@/components/ui/progress'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatInstallTile } from './NativeChatInstallTile'
import type { NativeChatInstallCard } from './native-chat-terminal-install-card'
import type {
  NativeChatInstallSlotInstall,
  NativeChatInstallSlotShown
} from './NativeChatInstallSlot'

/** The same install card, slimmed to one line above the composer for a chat that has messages. */
export function NativeChatInstallStrip(props: {
  slot: NativeChatInstallSlotShown
  agentLabel: string
}): React.JSX.Element {
  const { slot, agentLabel } = props
  return slot.kind === 'install' ? (
    <ManagedInstallStrip slot={slot} agentLabel={agentLabel} />
  ) : (
    <InstallStrip agent={slot.agent} agentLabel={agentLabel} {...slot.install} refusal={null} />
  )
}

function ManagedInstallStrip(props: {
  slot: NativeChatInstallSlotInstall
  agentLabel: string
}): React.JSX.Element {
  const { slot, agentLabel } = props
  const { card, pending, refusal, act } = useManagedRuntimeInstallCard(
    slot.observation,
    slot.state,
    agentLabel,
    'strip'
  )
  const { agent } = slot.observation.subject
  return (
    <InstallStrip
      {...{ agent, agentLabel, card, pending, refusal }}
      onAct={() => card.action && act(card.action)}
    />
  )
}

function InstallStrip(props: {
  agent: string
  agentLabel: string
  card: NativeChatInstallCard
  pending: boolean
  refusal: string | null
  onAct: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { agentLabel, card, pending, refusal, onAct } = props
  const { action, progress } = card
  const status = progress
    ? [progress.detail, progress.percentText].filter(Boolean).join(' · ')
    : card.detail
  return (
    <div
      data-native-chat-install="strip"
      className="flex items-center gap-3 rounded-xl border border-input bg-card px-3.5 py-3 text-sm shadow-xs"
    >
      <NativeChatInstallTile agent={props.agent} failed={card.tone === 'failed'} large={false} />
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-foreground">{card.title}</p>
        {status ? (
          <p
            role="status"
            aria-live="polite"
            className="text-xs text-muted-foreground tabular-nums"
          >
            {status}
          </p>
        ) : null}
        <CollapsePresence value={progress ? (progress.percent ?? 100) : null}>
          {(percent) => (
            <Progress
              value={percent}
              className="mt-2 h-1.5"
              aria-label={t('components.managed-runtime.progress', '{{agent}} download', {
                agent: agentLabel
              })}
            />
          )}
        </CollapsePresence>
        <CollapsePresence value={refusal || null}>
          {(reason) => (
            <p role="alert" className="mt-1 break-words text-xs text-destructive">
              {reason}
            </p>
          )}
        </CollapsePresence>
      </div>
      {card.tone === 'running' && !progress ? (
        <span className="flex size-8 shrink-0 items-center justify-center">
          <LoadingSpinner className="size-4" />
        </span>
      ) : null}
      {action ? (
        <Button
          size="sm"
          variant={action.kind === 'cancel' ? 'ghost' : 'default'}
          disabled={pending}
          onClick={onAct}
        >
          {action.kind === 'install' && card.tone === 'offer' ? <Download /> : null}
          {action.kind === 'website' ? <ExternalLink /> : null}
          {action.label}
        </Button>
      ) : null}
    </div>
  )
}
