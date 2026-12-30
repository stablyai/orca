import { AlertTriangle, CircleCheck } from 'lucide-react-native'
import type { AgentSessionHostStatusPresentation } from '../../../../../../src/shared/agent-session/view/agent-session-host-status-rows'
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
  const run = state.runs.antigravity
  // Shown with the action: this card can't recheck, so a repaired install must stay updatable.
  const explained = state.updates.find((update) => update.agent === 'antigravity')?.message
  const busy = run?.phase === 'running' || run?.phase === 'queued'
  const failed = run?.phase === 'failed'
  const failureOutput = failed && run.output.trim() ? run.output : null
  const text = updated
    ? t(
        'chat.hostStatus.antigravityUpdated',
        'Antigravity CLI updated. Start a new chat to use the new version.'
      )
    : nativeChatHostStatusCopy(t)['antigravity-outdated']
  const label =
    run?.phase === 'running'
      ? t('host.updates.updating', 'Updating…')
      : run?.phase === 'queued'
        ? t('host.updates.queued', 'Queued')
        : failed
          ? t('host.updates.tryAgain', 'Try again')
          : t('host.updates.update', 'Update')
  const note = state.unknown.antigravity
    ? t('host.updates.outcomeUnknown', 'Update outcome unknown')
    : (explained ?? (failed ? t('host.updates.updateFailed', 'Update failed') : null))
  return (
    <MobileNativeChatNoticeCard
      icon={updated ? CircleCheck : AlertTriangle}
      tone="amber"
      muted={updated}
      text={text}
      note={note ? { text: note } : null}
      action={
        updated
          ? null
          : {
              label,
              pending: busy,
              disabled: !cliUpdate.online || !cliUpdate.ready,
              onPress: () => void cliUpdate.run('antigravity')
            }
      }
      details={failureOutput}
      fontScale={fontScale}
      onLongPress={onLongPress}
    />
  )
}
