import { useEffect } from 'react'
import { AlertTriangle, CircleCheck } from 'lucide-react-native'
import type { AgentCliUpdateAgent } from '../../../../../../src/shared/agent-launch/installation/agent-cli-update'
import type { AgentCliUpdateRun } from '../../../../../../src/shared/agent-launch/installation/agent-cli-update-runs'
import {
  modelCliTooOldWords,
  modelCliUpdateState,
  type OwnCliTooOld
} from '../../../../../../src/shared/agent-session/failures/agent-session-model-failure-words'
import type { AgentSessionHostStatusPresentation } from '../../../../../../src/shared/agent-session/view/agent-session-host-status-rows'
import { useHostAgentCliUpdates } from '../../../../host-screen/identity/updates/host-agent-cli-updates'
import type { Translate } from '../../../../i18n/mobile-i18n'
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

type CliUpdateRpc = Extract<NonNullable<MobileNativeChatNoticeView['cliUpdate']>, { kind: 'rpc' }>

function MobileNativeChatAntigravityUpdateCard({
  cliUpdate,
  fontScale,
  onLongPress
}: {
  cliUpdate: CliUpdateRpc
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
      agent="antigravity"
      cliUpdate={updated ? null : cliUpdate}
      run={state.runs.antigravity}
      text={text}
      updated={updated}
      explained={explained}
      fontScale={fontScale}
      onLongPress={onLongPress}
    />
  )
}

function modelCliTooOldText(words: ReturnType<typeof modelCliTooOldWords>, t: Translate): string {
  switch (words.copy) {
    case 'requiresVersion':
      return t(
        'chat.notice.modelRequiresCliVersion',
        '{{model}} requires {{cli}} {{minVersion}} or later.',
        words.values
      )
    case 'requiresNewer':
      return t(
        'chat.notice.modelRequiresNewerCli',
        '{{model}} requires a newer {{cli}}.',
        words.values
      )
    case 'updated':
      return t('chat.notice.cliUpdatedSendAgain', '{{cli}} updated. Send again.', words.values)
    case 'updatedNewChat':
      return t(
        'chat.notice.cliUpdatedNewChat',
        '{{cli}} updated. Start a new chat to use the new version.',
        words.values
      )
  }
}

/** A model the person's own Claude Code or Codex is too old for. */
export function MobileNativeChatModelCliTooOldCard({
  tooOld,
  names,
  fontScale,
  onLongPress
}: {
  tooOld: OwnCliTooOld
  names: MobileNativeChatNoticeView
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const cliUpdate = names.cliUpdate?.kind === 'rpc' ? names.cliUpdate : null
  const host = useHostAgentCliUpdates(cliUpdate?.hostId ?? '')
  const check = cliUpdate?.online && cliUpdate.ready ? cliUpdate.check : null
  useEffect(() => check?.(), [check])
  const { updated, offered, blocked } = modelCliUpdateState(tooOld, host)
  const words = modelCliTooOldWords(
    tooOld,
    // Orca keeps the old agent while it has background work.
    updated ? (names.backgroundWork ? 'updatedNewChat' : 'updated') : undefined
  )
  return (
    <MobileNativeChatCliUpdateCard
      agent={tooOld.agent}
      cliUpdate={offered ? cliUpdate : null}
      run={host.runs[tooOld.agent]}
      text={modelCliTooOldText(words, t)}
      updated={updated}
      explained={blocked}
      fontScale={fontScale}
      onLongPress={onLongPress}
    />
  )
}

function MobileNativeChatCliUpdateCard({
  agent,
  cliUpdate,
  run,
  text,
  updated,
  explained,
  fontScale,
  onLongPress
}: {
  agent: AgentCliUpdateAgent
  /** Null when there is no update to start. */
  cliUpdate: CliUpdateRpc | null
  run: AgentCliUpdateRun | undefined
  text: string
  updated: boolean
  explained: string | undefined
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
      action={
        cliUpdate
          ? {
              label,
              pending: busy,
              disabled: !cliUpdate.online || !cliUpdate.ready,
              onPress: () => void cliUpdate.run(agent)
            }
          : null
      }
      details={failureOutput}
      fontScale={fontScale}
      onLongPress={onLongPress}
    />
  )
}
