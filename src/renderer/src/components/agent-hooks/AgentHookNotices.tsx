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
const FAILED_TOAST_ID = 'agent-hooks-install-failed'
const CARD_TOAST = { duration: Infinity, closeButton: false, unstyled: true } as const
const CARD_CLASS =
  'ml-auto w-(--width) rounded-xl border border-(--notice-border) bg-popover p-3.5 text-[13px] text-popover-foreground shadow-notice'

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

function turnOffCliHooks(): void {
  toast.dismiss(NOTICE_TOAST_ID)
  void Promise.resolve(appStoreActions.updateSettings({ agentStatusHooksEnabled: false })).then(
    () => toast.success(translate('agentHooks.disabledAll', 'Disabled CLI hooks'))
  )
}

// The row's own retry: a success clears the row's failure and shows nothing.
function retryInstall(agent: string): void {
  toast.dismiss(FAILED_TOAST_ID)
  void window.api.settings
    .setAgentHookEnabled?.({ agent, enabled: true })
    .catch((error: unknown) => console.error('Failed to install agent hooks:', error))
}

function CliHooksOnCard(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="status" className={CARD_CLASS}>
      <p className="text-sm font-semibold leading-snug">
        {t('agentHooks.noticeTitle', 'Live agent status is on')}
      </p>
      <p className="mt-1 leading-snug text-muted-foreground">
        {t(
          'agentHooks.noticeBody',
          'Orca set up CLI hooks so you can see when agents are working, waiting for your input, or done.'
        )}
      </p>
      <div className="mt-3 flex items-center gap-2">
        <Button
          type="button"
          variant="link-underlined"
          size="inlineInherit"
          onClick={openAgentStatusHooksSetting}
        >
          {t('agentHooks.noticeSettingsLink', 'Settings › Agents')}
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="ml-auto"
          onClick={turnOffCliHooks}
        >
          {t('agentHooks.turnOff', 'Turn off')}
        </Button>
        <Button type="button" size="sm" onClick={() => toast.dismiss(NOTICE_TOAST_ID)}>
          {t('agentHooks.gotIt', 'Got it')}
        </Button>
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
    <div role="alertdialog" aria-label={title} className={CARD_CLASS}>
      <div className="flex items-start gap-2">
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
        <p className="min-w-0 flex-1 text-sm font-semibold leading-snug">{title}</p>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          className="-mt-0.5 -mr-1 shrink-0"
          aria-label={t('common.close', 'Close')}
          onClick={() => toast.dismiss(FAILED_TOAST_ID)}
        >
          <X />
        </Button>
      </div>
      {line ? (
        // pl-6 = icon + gap, so the reason starts at the title's edge.
        <p className="mt-1 pl-6 leading-snug text-muted-foreground">{line}</p>
      ) : null}
      <div className="mt-3 flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onDetails}>
          {t('agentHooks.details', 'Details')}
        </Button>
        <Button type="button" size="sm" onClick={() => retryInstall(status.agent)}>
          {t('agentHooks.tryAgain', 'Try again')}
        </Button>
      </div>
    </div>
  )
}

/** Root-mounted: the first CLI launch's notice or failure, and the notice after a global switch to CLI. */
export function AgentHookNotices(): React.JSX.Element | null {
  const [details, setDetails] = useState<AgentHookInstallStatus | null>(null)
  useEffect(
    () =>
      window.api.agentHookNotice?.onNotice((notice: AgentHookNotice) => {
        if (notice.kind === 'on') {
          toast.custom(() => <CliHooksOnCard />, { ...CARD_TOAST, id: NOTICE_TOAST_ID })
          return
        }
        const onDetails = (): void => {
          toast.dismiss(FAILED_TOAST_ID)
          setDetails(notice.status)
        }
        toast.custom(() => <InstallFailedCard status={notice.status} onDetails={onDetails} />, {
          ...CARD_TOAST,
          id: FAILED_TOAST_ID
        })
      }),
    []
  )
  return details ? (
    <AgentHookInstallFailedDialog
      status={details}
      label={getAgentLabel(details.agent)}
      onClose={() => setDetails(null)}
      onTryAgain={() => retryInstall(details.agent)}
    />
  ) : null
}
