import { AlertTriangle, CircleCheck, Info } from 'lucide-react-native'
import type { AgentCliUpdateRun } from '#shared/agent-launch/installation/agent-cli-update-runs'
import type { AgentSessionHostStatusPresentation } from '#shared/agent-session/view/agent-session-host-status-rows'
import { useHostAgentCliUpdates } from '../../../../host-screen/identity/updates/host-agent-cli-updates'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatQuietNotice } from './MobileNativeChatQuietNotice'
import type { MobileNativeChatNoticeView } from './mobile-native-chat-notice-context'
import { nativeChatHostStatusCopy } from './native-chat-notice-copy'
import { MobileNativeChatNoticeCard } from './MobileNativeChatNoticeCard'

export function MobileNativeChatHostStatusRow({
  presentation,
  tone,
  fontScale,
  names,
  disclosureKey,
  onLongPress
}: {
  presentation: AgentSessionHostStatusPresentation
  tone: string | undefined
  fontScale: number
  names: MobileNativeChatNoticeView
  disclosureKey?: string
  onLongPress?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  if (tone === 'warning') {
    return (
      <MobileNativeChatWarningHostStatusCard
        presentation={presentation}
        fontScale={fontScale}
        names={names}
        onLongPress={onLongPress}
      />
    )
  }
  if (tone === 'notice') {
    return (
      <MobileNativeChatNoticeCard
        icon={Info}
        tone="neutral"
        text={nativeChatHostStatusCopy(t)[presentation]}
        fontScale={fontScale}
        onLongPress={onLongPress}
      />
    )
  }
  return (
    <MobileNativeChatQuietNotice
      fontScale={fontScale}
      disclosureKey={disclosureKey}
      onLongPress={onLongPress}
    >
      {nativeChatHostStatusCopy(t)[presentation]}
    </MobileNativeChatQuietNotice>
  )
}

function MobileNativeChatWarningHostStatusCard({
  presentation,
  fontScale,
  names,
  onLongPress
}: {
  presentation: AgentSessionHostStatusPresentation
  fontScale: number
  names: MobileNativeChatNoticeView
  onLongPress?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  if (presentation === 'antigravity-outdated' && names.cliUpdate?.kind === 'rpc') {
    return (
      <MobileNativeChatAntigravityUpdateCard
        cliUpdate={names.cliUpdate}
        fontScale={fontScale}
        onLongPress={onLongPress}
      />
    )
  }
  const runInTerminal = presentation === 'antigravity-outdated' ? names.onRunInTerminal : undefined
  const online = names.cliUpdate ? names.cliUpdate.online : true
  return (
    <MobileNativeChatNoticeCard
      icon={AlertTriangle}
      tone="amber"
      text={nativeChatHostStatusCopy(t)[presentation]}
      action={
        runInTerminal
          ? {
              label: t('host.updates.update', 'Update'),
              disabled: !online,
              onPress: () => runInTerminal('agy update')
            }
          : null
      }
      fontScale={fontScale}
      onLongPress={onLongPress}
    />
  )
}

function MobileNativeChatAntigravityUpdateCard({
  cliUpdate,
  fontScale,
  onLongPress
}: {
  cliUpdate: Extract<NonNullable<MobileNativeChatNoticeView['cliUpdate']>, { kind: 'rpc' }>
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const state = useHostAgentCliUpdates(cliUpdate.hostId)
  const updated = state.updated?.antigravity === true
  // Shown with the action: this card can't recheck, so a repaired install must stay updatable.
  const explained = state.updates.find((update) => update.agent === 'antigravity')?.message
  const text = updated
    ? t(
        'chat.hostStatus.antigravityUpdated',
        'Antigravity CLI updated. Start a new chat to use the new version.'
      )
    : nativeChatHostStatusCopy(t)['antigravity-outdated']
  return (
    <MobileNativeChatCliUpdateCard
      text={text}
      updated={updated}
      explained={explained}
      run={state.runs.antigravity ?? null}
      start={
        updated
          ? null
          : {
              disabled: !cliUpdate.online || !cliUpdate.ready,
              onPress: () => void cliUpdate.run('antigravity')
            }
      }
      fontScale={fontScale}
      onLongPress={onLongPress}
    />
  )
}

export function MobileNativeChatCliUpdateCard({
  text,
  updated,
  explained,
  run,
  start,
  fontScale,
  onLongPress
}: {
  text: string
  updated: boolean
  explained: string | undefined
  run: AgentCliUpdateRun | null
  /** Null when there is no update to start. */
  start: { disabled: boolean; onPress: () => void } | null
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const busy = run?.phase === 'running' || run?.phase === 'queued'
  const failed = run?.phase === 'failed'
  const failureOutput = failed && run.output.trim() ? run.output : null
  const label =
    run?.phase === 'running'
      ? t('host.updates.updating', 'Updating…')
      : run?.phase === 'queued'
        ? t('host.updates.queued', 'Queued')
        : failed
          ? t('host.updates.tryAgain', 'Try again')
          : t('host.updates.update', 'Update')
  const note = explained ?? (failed ? t('host.updates.updateFailed', 'Update failed') : null)
  return (
    <MobileNativeChatNoticeCard
      icon={updated ? CircleCheck : AlertTriangle}
      tone="amber"
      muted={updated}
      text={text}
      note={note ? { text: note } : null}
      action={start && { label, pending: busy, ...start }}
      details={failureOutput}
      fontScale={fontScale}
      onLongPress={onLongPress}
    />
  )
}
