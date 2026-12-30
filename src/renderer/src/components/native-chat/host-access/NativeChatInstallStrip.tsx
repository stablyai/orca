import { Download, ExternalLink } from 'lucide-react'
import { useManagedRuntimeInstallCard } from '@/components/managed-runtime/use-managed-runtime-install-card'
import { Button } from '@/components/ui/button'
import { CollapsePresence } from '@/components/ui/collapse'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Progress } from '@/components/ui/progress'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatInstallTile } from './NativeChatInstallTile'
import type { NativeChatInstallSlotInstall } from './NativeChatInstallSlot'
import type { NativeChatTerminalInstall } from './use-native-chat-terminal-install'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'

/** The same install card, slimmed to one line above the composer for a chat that has messages. */
export function NativeChatInstallStrip(props: {
  slot: NativeChatInstallSlotInstall
  agentLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const { slot, agentLabel } = props
  const { card, pending, refusal, act } = useManagedRuntimeInstallCard(
    slot.observation,
    slot.state,
    agentLabel,
    'strip'
  )
  const { action, progress } = card
  const status = progress
    ? [progress.detail, progress.percentText].filter(Boolean).join(' · ')
    : card.detail
  return (
    <InstallStripFrame agent={slot.observation.subject.agent} failed={card.tone === 'failed'}>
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
      {action ? (
        <Button
          size="sm"
          variant={action.kind === 'cancel' ? 'ghost' : 'default'}
          disabled={pending}
          onClick={() => act(action)}
        >
          {action.kind === 'install' && card.tone === 'offer' ? <Download /> : null}
          {action.label}
        </Button>
      ) : null}
    </InstallStripFrame>
  )
}

/** The same strip for an agent whose own installer runs in a terminal. */
export function NativeChatTerminalInstallStrip(props: {
  agent: AgentType
  install: NativeChatTerminalInstall
}): React.JSX.Element {
  const { card, busy, act } = props.install
  const { action } = card
  return (
    <InstallStripFrame agent={props.agent} failed={card.tone === 'failed'}>
      <div className="min-w-0 flex-1" role="status" aria-live="polite">
        <p className="font-semibold text-foreground">{card.title}</p>
        {card.detail ? <p className="text-xs text-muted-foreground">{card.detail}</p> : null}
      </div>
      {card.tone === 'running' ? (
        <span className="flex size-8 shrink-0 items-center justify-center">
          <LoadingSpinner className="size-4" />
        </span>
      ) : null}
      {action ? (
        <Button size="sm" disabled={busy} onClick={() => act(action)}>
          {action.kind === 'install' && card.tone === 'offer' ? <Download /> : null}
          {action.kind === 'website' ? <ExternalLink /> : null}
          {action.label}
        </Button>
      ) : null}
    </InstallStripFrame>
  )
}

function InstallStripFrame(props: {
  agent: AgentType
  failed: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      data-native-chat-install="strip"
      className="flex items-center gap-3 rounded-xl border border-input bg-card px-3.5 py-3 text-sm shadow-xs"
    >
      <NativeChatInstallTile agent={props.agent} failed={props.failed} large={false} />
      {props.children}
    </div>
  )
}
