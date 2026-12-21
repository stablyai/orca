import { useEffect, useRef, useState } from 'react'
import { Trans } from 'react-i18next'
import { CircleAlert, X } from 'lucide-react'
import { toast } from 'sonner'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AgentHookNotice } from '../../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { getSettingsTitleTargetId } from '../settings/section-layout/settings-target-highlight'
import { getAgentStatusHooksTitle } from '../settings/agents/behavior/agent-status-hooks-copy'
import {
  AgentHookInstallFailedDialog,
  agentHookInstallFailedTitle,
  agentHookSyntaxErrorPaths,
  isAgentHookInstallFailureResolved,
  joinAgentLabels
} from '../settings/agents/behavior/AgentHookInstallFailedDialog'

const NOTICE_TOAST_ID = 'agent-hooks-on'
const FAILED_TOAST_ID = 'agent-hooks-failed'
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

// A committed save retires the notice; a failed one keeps it so Turn off stays available.
function turnOffCliHooks(): void {
  void appStoreActions
    .updateSettingsOrThrow({ agentStatusHooksEnabled: false })
    .catch((error: unknown) => console.error('Failed to update settings:', error))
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

// Reinstalls only agents still turned on when the retry lands; a success shows nothing.
function retryInstall(statuses: readonly AgentHookInstallStatus[]): void {
  toast.dismiss(FAILED_TOAST_ID)
  for (const { agent } of statuses) {
    void window.api.settings
      .setAgentHookEnabled?.({ agent, enabled: true, retry: true })
      .catch((error: unknown) => console.error('Failed to install agent hooks:', error))
  }
}

// DiffSectionHeader's copy target; Radix closes a tooltip on click, so Copied holds it open.
function CopySettingsPaths({
  paths,
  children
}: {
  paths: string[]
  children?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const { canCopy, copyText, status } = useClipboardTextCopyFeedback(paths.join('\n'))
  if (!canCopy) {
    return <>{children}</>
  }
  return (
    <Tooltip open={open || status === 'copied'} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <span
          role="button"
          tabIndex={0}
          className="cursor-copy text-foreground hover:underline"
          onClick={() => void copyText()}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              void copyText()
            }
          }}
        >
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {status === 'copied'
          ? t('auto.components.editor.CheckRunCopyButton.copied', 'Copied')
          : paths.length > 1
            ? t('agentHooks.copyPaths', 'Copy paths')
            : t('agentHooks.copyPath', 'Copy path')}
      </TooltipContent>
    </Tooltip>
  )
}

function InstallFailedCard({
  statuses,
  onDetails
}: {
  statuses: AgentHookInstallStatus[]
  onDetails: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const agent = joinAgentLabels(statuses, 'agentHooks.liveStatusFailedTitle')
  const title =
    statuses.length > 3
      ? t(
          'agentHooks.liveStatusFailedTitleCount',
          'Couldn’t turn on live status for {{n}} agents',
          {
            n: statuses.length
          }
        )
      : t('agentHooks.liveStatusFailedTitle', 'Couldn’t turn on live status for {{agent}}', {
          agent
        })
  const syntaxPaths = agentHookSyntaxErrorPaths(statuses)
  const file = <CopySettingsPaths paths={syntaxPaths ?? []} />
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
            onClick={() => toast.dismiss(FAILED_TOAST_ID)}
          >
            <X />
          </Button>
        </div>
        {/* pl-6 = icon + gap, so the body starts at the title's edge. */}
        <p className={`pl-6 ${BODY_CLASS}`}>
          {!syntaxPaths ? (
            statuses.length > 1 ? (
              t(
                'agentHooks.liveStatusFailedBodyManyGeneric',
                'Orca uses hooks to show CLI agents’ statuses live.'
              )
            ) : (
              t(
                'agentHooks.liveStatusFailedBodyGeneric',
                'Orca uses hooks to show {{agent}} CLI agents’ statuses live.',
                { agent }
              )
            )
          ) : statuses.length > 1 ? (
            <Trans
              i18n={i18n}
              defaults={t(
                'agentHooks.liveStatusFailedBodyMany',
                'Orca uses hooks to show CLI agents’ statuses live. Fix the syntax errors in their <file>settings files</file>, then try again.'
              )}
              components={{ file }}
            />
          ) : (
            <Trans
              i18n={i18n}
              defaults={t(
                'agentHooks.liveStatusFailedBody',
                'Orca uses hooks to show {{agent}} CLI agents’ statuses live. Fix the syntax error in the <file>{{agent}} settings file</file>, then try again.'
              )}
              values={{ agent }}
              components={{ file }}
            />
          )}
        </p>
        <div className="mt-3 flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onDetails}>
            {t('agentHooks.details', 'Details')}
          </Button>
          <Button type="button" size="sm" onClick={() => retryInstall(statuses)}>
            {t('agentHooks.tryAgain', 'Try again')}
          </Button>
        </div>
      </div>
    </div>
  )
}

/** Root-mounted: the notice at the first CLI launch and after a global switch to CLI, and that switch's or turning hooks on's failure. */
export function AgentHookNotices(): React.JSX.Element | null {
  const t = useTranslate()
  const [details, setDetails] = useState<AgentHookInstallStatus[] | null>(null)
  const stopWatchingFailure = useRef<(() => void) | null>(null)
  // The store holds committed settings only, so a rolled-back save keeps the notices.
  const hooksOff = useAppStoreKey(
    'settings',
    (settings) => settings?.agentStatusHooksEnabled === false
  )
  useEffect(() => {
    if (hooksOff) {
      toast.dismiss(NOTICE_TOAST_ID)
      toast.dismiss(FAILED_TOAST_ID)
    }
  }, [hooksOff])
  useEffect(() => {
    const unsubscribe = window.api.settings.onAgentHookNotice?.((notice: AgentHookNotice) => {
      if (notice.kind === 'on') {
        toast.custom(() => <CliHooksOnCard />, { ...CARD_TOAST, id: NOTICE_TOAST_ID })
        return
      }
      const { statuses } = notice
      const agents = statuses.map((status) => status.agent)
      stopWatchingFailure.current?.()
      // A later successful write for these agents, from any window or the CLI, retires the card.
      const stop =
        window.api.settings.onAgentHookOutcomes?.((outcomes) => {
          if (!agents.some((agent) => outcomes.includes(agent))) {
            return
          }
          void window.api.settings
            .getAgentHookRows?.(agents)
            .then((rows) => {
              if (
                stopWatchingFailure.current === stop &&
                isAgentHookInstallFailureResolved(statuses, rows)
              ) {
                toast.dismiss(FAILED_TOAST_ID)
              }
            })
            .catch((error: unknown) => console.error('Failed to read agent hooks:', error))
        }) ?? null
      stopWatchingFailure.current = stop
      const onDetails = (): void => {
        toast.dismiss(FAILED_TOAST_ID)
        setDetails(statuses)
      }
      toast.custom(() => <InstallFailedCard statuses={statuses} onDetails={onDetails} />, {
        ...CARD_TOAST,
        id: FAILED_TOAST_ID,
        onDismiss: () => {
          if (stopWatchingFailure.current === stop) {
            stop?.()
            stopWatchingFailure.current = null
          }
        }
      })
    })
    return () => {
      unsubscribe?.()
      stopWatchingFailure.current?.()
      stopWatchingFailure.current = null
    }
  }, [])
  return details ? (
    <AgentHookInstallFailedDialog
      statuses={details}
      title={agentHookInstallFailedTitle(details, t)}
      onClose={() => setDetails(null)}
      onTryAgain={() => retryInstall(details)}
    />
  ) : null
}
