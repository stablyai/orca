import { useEffect, useState } from 'react'
import { CircleAlert, X } from 'lucide-react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { appStoreActions } from '@/store/actions'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import type { AgentHookNotice } from '../../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { getSettingsTitleTargetId } from '../settings/section-layout/settings-target-highlight'
import { getAgentStatusHooksTitle } from '../settings/agents/behavior/agent-status-hooks-copy'
import {
  AgentHookInstallFailedDialog,
  agentHookFailedTitle,
  agentHookFailureLine
} from '../settings/agents/behavior/AgentHookInstallFailedDialog'

const NOTICE_TOAST_ID = 'agent-hooks-on'
const failedToastId = (agent: string): string => `agent-hooks-install-failed:${agent}`
const CARD_TOAST = { duration: Infinity, closeButton: false, unstyled: true } as const
const CARD_CLASS =
  'ml-auto w-(--width) rounded-lg border border-(--notice-border) bg-(--notice-surface) px-[18px] py-4 text-sm text-popover-foreground shadow-notice'
const TITLE_CLASS = 'text-[15px] leading-snug font-semibold [overflow-wrap:anywhere]'
const BODY_CLASS = 'mt-1.5 leading-[1.45] text-(--notice-description) [overflow-wrap:anywhere]'

function openAgentStatusHooksSetting(): void {
  toast.dismiss(NOTICE_TOAST_ID)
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
      toast.dismiss(NOTICE_TOAST_ID)
      toast.success(translate('agentHooks.disabledAll', 'Disabled CLI hooks'))
    },
    (error: unknown) => console.error('Failed to update settings:', error)
  )
}

// Reinstalls only an agent still turned on when the retry lands; a success shows nothing.
function retryInstall(agent: string): void {
  toast.dismiss(failedToastId(agent))
  void window.api.settings
    .setAgentHookEnabled?.({ agent, enabled: true, retry: true })
    .catch((error: unknown) => console.error('Failed to install agent hooks:', error))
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

function InstallFailedCard({
  status,
  onDetails
}: {
  status: AgentHookInstallStatus
  onDetails: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const title = agentHookFailedTitle(getAgentLabel(status.agent), t)
  const line = agentHookFailureLine(status, t)
  return (
    <div data-toast-card className={CARD_CLASS}>
      <div role="alertdialog" aria-label={title}>
        <div className="flex items-start gap-2">
          <CircleAlert className="mt-px size-4 shrink-0 text-destructive" aria-hidden />
          <p className={`min-w-0 flex-1 ${TITLE_CLASS}`}>{title}</p>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            className="-mt-0.5 -mr-1.5 shrink-0"
            aria-label={t('common.close', 'Close')}
            onClick={() => toast.dismiss(failedToastId(status.agent))}
          >
            <X />
          </Button>
        </div>
        {/* pl-6 = icon + gap, so the reason starts at the title's edge. */}
        {line ? <p className={`pl-6 ${BODY_CLASS}`}>{line}</p> : null}
        <div className="mt-3 flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onDetails}>
            {t('agentHooks.details', 'Details')}
          </Button>
          <Button type="button" size="sm" onClick={() => retryInstall(status.agent)}>
            {t('agentHooks.tryAgain', 'Try again')}
          </Button>
        </div>
      </div>
    </div>
  )
}

/** Root-mounted: the first CLI launch's notice or failure, and the notice after a global switch to CLI. */
export function AgentHookNotices(): React.JSX.Element | null {
  const [details, setDetails] = useState<AgentHookInstallStatus | null>(null)
  useEffect(() => {
    const shown = new Set<string>()
    const offNotice = window.api.settings.onAgentHookNotice?.((notice: AgentHookNotice) => {
      if (notice.kind === 'on') {
        toast.custom(() => <CliHooksOnCard />, { ...CARD_TOAST, id: NOTICE_TOAST_ID })
        return
      }
      const { status } = notice
      const id = failedToastId(status.agent)
      const onDetails = (): void => {
        toast.dismiss(id)
        setDetails(status)
      }
      shown.add(status.agent)
      toast.custom(() => <InstallFailedCard status={status} onDetails={onDetails} />, {
        ...CARD_TOAST,
        id,
        onDismiss: () => shown.delete(status.agent)
      })
    })
    // A later success, or the agent or master turned off anywhere, retires that agent's failure.
    const offFailures = window.api.settings.onAgentHookInstallFailures?.((failures) => {
      const failing = new Set<string>(failures.map((status) => status.agent))
      for (const agent of shown) {
        if (!failing.has(agent)) {
          shown.delete(agent)
          toast.dismiss(failedToastId(agent))
        }
      }
      setDetails((open) => (open && !failing.has(open.agent) ? null : open))
    })
    return () => {
      offNotice?.()
      offFailures?.()
    }
  }, [])
  return details ? (
    <AgentHookInstallFailedDialog
      status={details}
      label={getAgentLabel(details.agent)}
      onClose={() => setDetails(null)}
      onTryAgain={() => retryInstall(details.agent)}
    />
  ) : null
}
