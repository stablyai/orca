import { useEffect } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AgentHookNotice } from '../../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import { getSettingsTitleTargetId } from '../settings/section-layout/settings-target-highlight'
import { getAgentStatusHooksTitle } from '../settings/agents/behavior/agent-status-hooks-copy'

const NOTICE_TOAST_ID = 'agent-hooks-on'
const CARD_TOAST = { duration: Infinity, closeButton: false, unstyled: true } as const
const CARD_CLASS =
  'ml-auto w-(--width) rounded-lg border border-(--notice-border) bg-(--notice-surface) px-[18px] py-4 text-sm text-popover-foreground shadow-notice'
const TITLE_CLASS = 'text-[15px] leading-snug font-semibold [overflow-wrap:anywhere]'
const BODY_CLASS = 'mt-1.5 leading-[1.45] text-(--notice-description) [overflow-wrap:anywhere]'

function openAgentStatusHooksSetting(): void {
  appStoreActions.openSettingsTarget({
    pane: 'agents',
    repoId: null,
    hostScope: { kind: 'local' },
    sectionId: getSettingsTitleTargetId(getAgentStatusHooksTitle())
  })
  appStoreActions.openSettingsPage()
}

// Confirm only a committed save; a failed one keeps the notice so Turn off stays available.
function turnOffCliHooks(): void {
  void appStoreActions.updateSettingsOrThrow({ agentStatusHooksEnabled: false }).then(
    () => {
      toast.success(translate('agentHooks.disabledAll', 'Disabled CLI hooks'))
    },
    (error: unknown) => console.error('Failed to update settings:', error)
  )
}

function CliHooksOnCard(): React.JSX.Element {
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
            onClick={openAgentStatusHooksSetting}
          >
            {t('agentHooks.noticeSettingsLink', 'Settings › Agents')}
          </Button>
          <div className="ml-auto flex gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={turnOffCliHooks}>
              {t('agentHooks.turnOff', 'Turn off')}
            </Button>
            <Button type="button" size="sm" onClick={() => toast.dismiss(NOTICE_TOAST_ID)}>
              {t('agentHooks.gotIt', 'Got it')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Root-mounted: the notice at the first CLI launch and after a global switch to CLI. */
export function AgentHookNotices(): null {
  // The store holds committed settings only, so a rolled-back save keeps the notice.
  const hooksOff = useAppStoreKey(
    'settings',
    (settings) => settings?.agentStatusHooksEnabled === false
  )
  useEffect(() => {
    if (hooksOff) {
      toast.dismiss(NOTICE_TOAST_ID)
    }
  }, [hooksOff])
  useEffect(
    () =>
      window.api.settings.onAgentHookNotice?.((notice: AgentHookNotice) => {
        if (notice.kind === 'on') {
          toast.custom(() => <CliHooksOnCard />, { ...CARD_TOAST, id: NOTICE_TOAST_ID })
        }
      }),
    []
  )
  return null
}
