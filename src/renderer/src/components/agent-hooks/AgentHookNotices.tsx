import { useEffect, useState } from 'react'
import { Trans } from 'react-i18next'
import { CircleAlert, X } from 'lucide-react'
import { toast } from 'sonner'
import { getIntlLocaleForCopy, i18n } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { normalizeAgentHookWriteTarget } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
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

type FailedAgentHook = {
  agent: TuiAgent
  /** Main's full result, or the error that kept the edit from saving. */
  status?: AgentHookInstallStatus
  saveError?: unknown
  /** Main skips a retry whose saved choice has changed; an edit that never saved is sent again as is. */
  retry: boolean
}

type AgentHookFailure = {
  failed: FailedAgentHook[]
  enabled: boolean
  tryAgain: (failed: FailedAgentHook[]) => void
}

let shownFailure: (AgentHookFailure & { id: string | number }) | null = null

// Updates the toast on screen; a new one gets its own id, since sonner drops an id reshown while it closes.
function showFailure(failure: AgentHookFailure): void {
  const id = toast.custom(() => <FailedCard {...failure} />, {
    ...CARD_TOAST,
    id: shownFailure?.id,
    onDismiss: (dismissed) => {
      if (shownFailure?.id === dismissed.id) {
        shownFailure = null
      }
    }
  })
  shownFailure = { ...failure, id }
}

function dismissFailure(): void {
  if (shownFailure) {
    toast.dismiss(shownFailure.id)
    shownFailure = null
  }
}

/** A newer edit or a later success of these agents drops them from the toast. */
function retireFailure(agents: readonly TuiAgent[]): void {
  const failed = shownFailure?.failed.filter(({ agent }) => !agents.includes(agent))
  if (!shownFailure || failed?.length === shownFailure.failed.length) {
    return
  }
  if (failed?.length) {
    showFailure({ ...shownFailure, failed })
  } else {
    dismissFailure()
  }
}

function settleEdit(
  agents: readonly TuiAgent[],
  failed: FailedAgentHook[],
  enabled: boolean,
  explicit: boolean
): void {
  if (failed.length) {
    const tryAgain = (edits: FailedAgentHook[]): void =>
      void editAgentHooks(edits, enabled, explicit)
    showFailure({ failed, enabled, tryAgain })
  } else {
    retireFailure(agents)
  }
}

/** Turns these agents' hooks on or off and shows one toast for those that failed. */
export async function editAgentHooks(
  edits: readonly Pick<FailedAgentHook, 'agent' | 'retry'>[],
  enabled: boolean,
  explicit = true
): Promise<void> {
  const agents = edits.map(({ agent }) => agent)
  retireFailure(agents)
  const failed = await Promise.all(
    edits.map(async ({ agent, retry }): Promise<FailedAgentHook[]> => {
      try {
        const edit = { agent, enabled, retry, explicit }
        const statuses = (await window.api.settings.setAgentHookEnabled?.(edit)) ?? []
        return statuses.map((status) => ({ agent, status, retry: true }))
      } catch (saveError) {
        console.error('Failed to save agent hooks:', saveError)
        return [{ agent, saveError, retry }]
      }
    })
  )
  settleEdit(agents, failed.flat(), enabled, explicit)
}

/** The master switch turned on: main reports failed installs, so only a failed save is handled here. */
export async function turnOnAgentHooks(): Promise<void> {
  dismissFailure()
  try {
    await appStoreActions.updateSettingsOrThrow({ agentStatusHooksEnabled: true })
  } catch (saveError) {
    console.error('Failed to update settings:', saveError)
    const { detectedAgentIds, settings } = useAppStore.getState()
    const failed = (detectedAgentIds ?? [])
      .filter(
        (agent) =>
          normalizeAgentHookWriteTarget(agent) === agent &&
          isTuiAgentEnabled(agent, settings?.disabledTuiAgents)
      )
      .map((agent) => ({ agent, saveError, retry: false }))
    if (failed.length) {
      showFailure({ failed, enabled: true, tryAgain: () => void turnOnAgentHooks() })
    }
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
  const { copyText, status } = useClipboardTextCopyFeedback(paths.join('\n'))
  return (
    <Tooltip open={open || status === 'copied'} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="link-underlined"
          size="inlineInherit"
          className="cursor-copy"
          onClick={() => void copyText()}
        >
          {children}
        </Button>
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

type FailureCause = 'parse' | 'read' | 'version' | 'permission' | 'disk_full' | 'not_found' | 'save'

const ERROR_CODE_CAUSES = new Map<string | undefined, FailureCause>([
  ['EACCES', 'permission'],
  ['EPERM', 'permission'],
  ['EROFS', 'permission'],
  ['ENOSPC', 'disk_full'],
  ['EDQUOT', 'disk_full']
])

function failureCause({ status }: FailedAgentHook): FailureCause | undefined {
  if (!status) {
    return 'save'
  }
  const { failureKind, skipReason, errorCode } = status
  if (failureKind === 'parse' || failureKind === 'read' || failureKind === 'version') {
    return failureKind
  }
  return skipReason === 'cli_not_found' ? 'not_found' : ERROR_CODE_CAUSES.get(errorCode)
}

/** One sentence when every agent failed for the same known cause; otherwise the title stands alone. */
function failureBody(failed: FailedAgentHook[], agent: string, t: Translate): React.ReactNode {
  const [cause, ...otherCauses] = new Set(failed.map(failureCause))
  if (otherCauses.length) {
    return null
  }
  const many = failed.length > 1
  let fileSentence: string
  switch (cause) {
    case 'save':
      return t('agentHooks.failedSave', 'Orca couldn’t save your settings.')
    case 'disk_full':
      return t('agentHooks.failedDiskFull', 'Your disk is full.')
    case 'not_found':
      return many
        ? null
        : t('agentHooks.failedNotFound', 'Orca couldn’t find {{agent}} on this computer.', {
            agent
          })
    case 'version':
      return many
        ? null
        : t('agentHooks.failedVersion', 'This {{agent}} version doesn’t support live status.', {
            agent
          })
    case 'parse':
      fileSentence = many
        ? t(
            'agentHooks.liveStatusFailedBodyMany',
            'Fix the syntax errors in their <file>settings files</file>, then try again.'
          )
        : t(
            'agentHooks.liveStatusFailedBody',
            'Fix the syntax error in the <file>{{agent}} settings file</file>, then try again.'
          )
      break
    case 'permission':
      fileSentence = many
        ? t(
            'agentHooks.failedPermissionMany',
            'Orca doesn’t have permission to change their <file>settings files</file>.'
          )
        : t(
            'agentHooks.failedPermission',
            'Orca doesn’t have permission to change the <file>{{agent}} settings file</file>.'
          )
      break
    case 'read':
      fileSentence = many
        ? t('agentHooks.failedReadMany', 'Orca couldn’t read their <file>settings files</file>.')
        : t('agentHooks.failedRead', 'Orca couldn’t read the <file>{{agent}} settings file</file>.')
      break
    case undefined:
      return null
  }
  const paths = failed.flatMap(({ status }) => status?.configPath || [])
  if (paths.length < failed.length) {
    return null
  }
  return (
    <Trans
      i18n={i18n}
      defaults={fileSentence}
      values={{ agent }}
      components={{ file: <CopySettingsPaths paths={paths} /> }}
    />
  )
}

function FailedCard({ failed, enabled, tryAgain }: AgentHookFailure): React.JSX.Element {
  const t = useTranslate()
  const agent = new Intl.ListFormat(getIntlLocaleForCopy('agentHooks.liveStatusFailedTitle'), {
    type: 'conjunction'
  }).format(failed.map((failure) => getAgentLabel(failure.agent)))
  const title = !enabled
    ? t('agentHooks.removeFailedTitle', 'Couldn’t remove CLI hooks for {{agent}}', { agent })
    : failed.length > 2
      ? t(
          'agentHooks.liveStatusFailedTitleCount',
          'Couldn’t turn on live status for {{n}} agents',
          { n: failed.length }
        )
      : t('agentHooks.liveStatusFailedTitle', 'Couldn’t turn on live status for {{agent}}', {
          agent
        })
  const body = failureBody(failed, agent, t)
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
            onClick={dismissFailure}
          >
            <X />
          </Button>
        </div>
        {/* pl-6 = icon + gap, so the body starts at the title's edge. */}
        {body ? <p className={`pl-6 ${BODY_CLASS}`}>{body}</p> : null}
        <div className="mt-3 flex justify-end">
          <Button type="button" size="sm" onClick={() => tryAgain(failed)}>
            {t('agentHooks.tryAgain', 'Try again')}
          </Button>
        </div>
      </div>
    </div>
  )
}

/** Root-mounted: the notice at the first CLI launch and after a global switch to CLI, and the failures main reports. */
export function AgentHookNotices(): null {
  // The store holds committed settings only, so a rolled-back save keeps the notices.
  const hooksOff = useAppStoreKey(
    'settings',
    (settings) => settings?.agentStatusHooksEnabled === false
  )
  useEffect(() => {
    if (hooksOff) {
      toast.dismiss(NOTICE_TOAST_ID)
      dismissFailure()
    }
  }, [hooksOff])
  useEffect(
    () =>
      window.api.settings.onAgentHookNotice?.((notice) => {
        if (notice.kind === 'on') {
          toast.custom(() => <CliHooksOnCard />, { ...CARD_TOAST, id: NOTICE_TOAST_ID })
          return
        }
        const failed = notice.failed.map((status) => ({ agent: status.agent, status, retry: true }))
        settleEdit(notice.agents, failed, true, notice.explicit)
      }),
    []
  )
  return null
}
