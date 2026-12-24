import { useEffect } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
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
    <div
      data-toast-card
      className="ml-auto w-(--width) rounded-lg border border-(--notice-border) bg-(--notice-surface) px-[18px] py-4 text-sm text-popover-foreground shadow-notice"
    >
      <div role="status">
        <p className="text-[15px] leading-snug font-semibold [overflow-wrap:anywhere]">
          {t('agentHooks.noticeTitle', 'Live agent status is on')}
        </p>
        <p className="mt-1.5 leading-[1.45] text-(--notice-description) [overflow-wrap:anywhere]">
          {t(
            'agentHooks.noticeBody',
            'Orca set up CLI hooks so you can see when agents are working, waiting for your input, or done.'
          )}
        </p>
        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <Button
            type="button"
            variant="link-underlined"
            size="inlineInherit"
            onClick={() => {
              trackNotice(notice, 'settings')
              openAgentStatusHooksSetting()
            }}
          >
            {t('agentHooks.noticeSettingsLink', 'Settings › Agents')}
          </Button>
          <div className="ml-auto flex gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                trackNotice(notice, 'turn_off')
                onTurnOff()
              }}
            >
              {t('agentHooks.turnOff', 'Turn off')}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                trackNotice(notice, 'got_it')
                onDismiss()
              }}
            >
              {t('agentHooks.gotIt', 'Got it')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
