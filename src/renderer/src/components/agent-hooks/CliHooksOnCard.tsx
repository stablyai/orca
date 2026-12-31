import { useEffect } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { FeatureEnabledNotice } from '@/components/shared/FeatureEnabledNotice'
import { track } from '@/diagnostics/telemetry/telemetry'
import { appStoreActions } from '@/store/actions'
import { normalizeAgentHookWriteTarget } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookNotice } from '../../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { EventProps } from '../../../../shared/telemetry/telemetry-event-classification'
import { getSettingsTitleTargetId } from '../settings/section-layout/settings-target-highlight'
import { getAgentStatusHooksTitle } from '../settings/agents/behavior/agent-status-hooks-copy'

type HooksOnNotice = Extract<AgentHookNotice, { kind: 'on' }>

function openAgentStatusHooksSetting(): void {
  appStoreActions.openSettingsTarget({
    pane: 'agents',
    repoId: null,
    hostScope: { kind: 'local' },
    sectionId: getSettingsTitleTargetId(getAgentStatusHooksTitle())
  })
  appStoreActions.openSettingsPage()
}

function trackNotice(
  notice: HooksOnNotice,
  action: EventProps<'agent_hook_notice'>['action']
): void {
  const agent = notice.agent ? normalizeAgentHookWriteTarget(notice.agent) : null
  track('agent_hook_notice', { action, source: notice.source, ...(agent && { agent }) })
}

export function CliHooksOnCard({
  notice,
  claimShown,
  onTurnOff,
  onDismiss
}: {
  notice: HooksOnNotice
  claimShown: () => boolean
  onTurnOff: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  useEffect(() => {
    const show = (): void => {
      if (document.visibilityState === 'visible' && claimShown()) {
        trackNotice(notice, 'shown')
      }
    }
    if (document.visibilityState === 'visible') {
      show()
      return
    }
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') {
        show()
        document.removeEventListener('visibilitychange', onVisibility)
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [claimShown, notice])

  return (
    <FeatureEnabledNotice
      title={t('agentHooks.noticeTitle', 'Live agent status is on')}
      description={t(
        'agentHooks.noticeBody',
        'Orca set up CLI hooks so you can see when agents are working, waiting for your input, or done.'
      )}
      settings={{
        label: t('agentHooks.noticeSettingsLink', 'Settings › Agents'),
        onClick: () => {
          trackNotice(notice, 'settings')
          openAgentStatusHooksSetting()
        }
      }}
      turnOff={{
        label: t('agentHooks.turnOff', 'Turn off'),
        onClick: () => {
          trackNotice(notice, 'turn_off')
          onTurnOff()
        }
      }}
      gotIt={{
        label: t('agentHooks.gotIt', 'Got it'),
        onClick: () => {
          trackNotice(notice, 'got_it')
          onDismiss()
        }
      }}
    />
  )
}
