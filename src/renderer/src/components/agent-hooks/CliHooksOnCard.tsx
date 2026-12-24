import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { appStoreActions } from '@/store/actions'
import { getSettingsTitleTargetId } from '../settings/section-layout/settings-target-highlight'
import { getAgentStatusHooksTitle } from '../settings/agents/behavior/agent-status-hooks-copy'
import { trackAgentHookNotice, type AgentHookNoticeContext } from './agent-hook-controls-telemetry'

export const NOTICE_TOAST_ID = 'agent-hooks-on'
export const CARD_CLASS =
  'ml-auto w-(--width) rounded-lg border border-(--notice-border) bg-(--notice-surface) px-[18px] py-4 text-sm text-popover-foreground shadow-notice'
export const TITLE_CLASS = 'text-[15px] leading-snug font-semibold [overflow-wrap:anywhere]'
export const BODY_CLASS =
  'mt-1.5 leading-[1.45] text-(--notice-description) [overflow-wrap:anywhere]'

function openAgentStatusHooksSetting(): void {
  appStoreActions.openSettingsTarget({
    pane: 'agents',
    repoId: null,
    hostScope: { kind: 'local' },
    sectionId: getSettingsTitleTargetId(getAgentStatusHooksTitle())
  })
  appStoreActions.openSettingsPage()
}

export function CliHooksOnCard({
  notice,
  onTurnOff
}: {
  notice: AgentHookNoticeContext
  onTurnOff: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div data-toast-card className={CARD_CLASS}>
      <div role="status">
        <p className={TITLE_CLASS}>{t('agentHooks.noticeTitle', 'Live agent status is on')}</p>
        <p className={BODY_CLASS}>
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
              trackAgentHookNotice('settings', notice)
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
                trackAgentHookNotice('turn_off', notice)
                onTurnOff()
              }}
            >
              {t('agentHooks.turnOff', 'Turn off')}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                trackAgentHookNotice('got_it', notice)
                toast.dismiss(NOTICE_TOAST_ID)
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
