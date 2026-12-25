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
import { localAgentInventoryContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  normalizeAgentHookWriteTarget,
  readAgentHookAdmission
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentHookEditWanted } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { AgentHookEdit } from '../../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { AgentHookFailureDetails } from './AgentHookFailureDetails'
import { CliHooksOnCard } from './CliHooksOnCard'

const NOTICE_TOAST_ID = 'agent-hooks-on'
const CARD_TOAST = { duration: Infinity, closeButton: false, unstyled: true } as const
const CARD_CLASS =
  'ml-auto w-(--width) rounded-lg border border-(--notice-border) bg-(--notice-surface) px-[18px] py-4 text-sm text-popover-foreground shadow-notice'
const TITLE_CLASS = 'text-[15px] leading-snug font-semibold [overflow-wrap:anywhere]'
const BODY_CLASS = 'mt-1.5 leading-[1.45] text-(--notice-description) [overflow-wrap:anywhere]'

/** Main's result for an agent, or only the agent when the edit itself did not save. */
type FailedAgentHook = { agent: TuiAgent } & Partial<Omit<AgentHookInstallStatus, 'agent'>>

/** Nothing failed by name when the main switch did not save before any agent was detected. */
type AgentHookFailure = Omit<AgentHookEdit, 'agents'> & { failed: FailedAgentHook[] }

// The agents each unanswered edit still speaks for: a newer edit takes its agents, a newly saved choice takes all.
const pendingEdits = new Set<Set<TuiAgent>>()

let failureCount = 0
let shownFailure: (AgentHookFailure & { id: string | number; failureKey: number }) | null = null
let activeNoticeClaim: (() => boolean) | null = null

function dismissNotice(): void {
  activeNoticeClaim?.()
  toast.dismiss(NOTICE_TOAST_ID)
}

// Updates the toast on screen; a new one gets its own id, since sonner drops an id reshown while it closes.
function showFailure(failure: AgentHookFailure, failureKey = ++failureCount): void {
  const id = toast.custom(() => <FailedCard {...failure} failureKey={failureKey} />, {
    ...CARD_TOAST,
    id: shownFailure?.id,
    onDismiss: (dismissed) => {
      if (shownFailure?.id === dismissed.id) {
        shownFailure = null
      }
    }
  })
  shownFailure = { ...failure, id, failureKey }
}

// Sonner measures a toast only when it is shown.
function remeasureFailure(): void {
  if (shownFailure) {
    showFailure(shownFailure, shownFailure.failureKey)
  }
}

function dismissFailure(): void {
  if (shownFailure) {
    toast.dismiss(shownFailure.id)
    shownFailure = null
  }
}

/** A newer edit or a later success of these agents drops them from the toast; an unsaved edit goes as a whole. */
function retireFailure(agents: readonly TuiAgent[]): void {
  if (shownFailure) {
    const { failed, retry } = shownFailure
    const left = failed.filter(({ agent }) => retry === 'saved' && !agents.includes(agent))
    if (left.length === 0) {
      dismissFailure()
    } else if (left.length < failed.length) {
      showFailure({ ...shownFailure, failed: left }, shownFailure.failureKey)
    }
  }
}

function settleEdit(agents: readonly TuiAgent[], failure: AgentHookFailure): void {
  if (failure.failed.length) {
    showFailure(failure)
  } else if (shownFailure?.retry === 'saved') {
    // A success says nothing about a later save that failed.
    retireFailure(agents)
  }
}

function tryAgain({ failed, enabled, origin, retry }: AgentHookFailure): void {
  // A dismissed card stays clickable while it closes.
  if (shownFailure?.failed !== failed) {
    return
  }
  if (origin === 'master' && retry === 'unsaved') {
    void setAllAgentHooks(enabled)
  } else {
    void editAgentHooks({ agents: failed.map(({ agent }) => agent), enabled, origin, retry })
  }
}

/** Turns these agents' hooks on or off and shows one toast for those that failed. */
export async function editAgentHooks(edit: AgentHookEdit): Promise<void> {
  const { agents, enabled, origin } = edit
  for (const older of pendingEdits) {
    // The main switch waits with no agents of its own, so only a set emptied here goes.
    const waiting = older.size
    agents.forEach((agent) => older.delete(agent))
    if (waiting > 0 && older.size === 0) {
      pendingEdits.delete(older)
    }
  }
  const pending = new Set(agents)
  pendingEdits.add(pending)
  retireFailure(agents)
  let failed: FailedAgentHook[]
  let retry: AgentHookEdit['retry'] = 'saved'
  try {
    failed = (await window.api.settings.setAgentHookEnabled?.(edit)) ?? []
  } catch (error) {
    console.error('Failed to save agent hooks:', error)
    if (!pendingEdits.has(pending)) {
      return
    }
    failed = agents.map((agent) => ({ agent }))
    retry = edit.retry ?? 'unsaved'
  }
  pendingEdits.delete(pending)
  failed = failed.filter(({ agent }) => pending.has(agent))
  settleEdit([...pending], { failed, enabled, origin, retry })
}

/** The main switch: main reports failed installs and removals, so only a failed save is handled here. */
export async function setAllAgentHooks(enabled: boolean): Promise<void> {
  const pending = new Set<TuiAgent>()
  pendingEdits.clear()
  pendingEdits.add(pending)
  dismissFailure()
  try {
    await appStoreActions.updateSettingsOrThrow({ agentStatusHooksEnabled: enabled })
  } catch (error) {
    console.error('Failed to update settings:', error)
    if (pendingEdits.has(pending)) {
      const { localDetectedAgentIdsByContext, settings } = useAppStore.getState()
      // The switch is for this computer, even while the current project runs in WSL.
      // The complete inventory is known only once the list was opened.
      const detected =
        localDetectedAgentIdsByContext[localAgentInventoryContextKey(undefined, true)] ??
        localDetectedAgentIdsByContext[localAgentInventoryContextKey(undefined)]
      const agents = (detected ?? []).filter(
        (agent) =>
          normalizeAgentHookWriteTarget(agent) === agent &&
          isTuiAgentEnabled(agent, settings?.disabledTuiAgents)
      )
      const failed = agents.map((agent) => ({ agent }))
      showFailure({ failed, enabled, origin: 'master', retry: 'unsaved' })
    }
  }
  pendingEdits.delete(pending)
}

// DiffSectionHeader's copy target; Radix closes a tooltip on click, so Copied holds it open.
function CopySettingsPaths({
  paths,
  children
}: React.PropsWithChildren<{ paths: string[] }>): React.JSX.Element {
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

function failureCause(failed: FailedAgentHook): FailureCause | undefined {
  const { state, failureKind, skipReason, errorCode } = failed
  if (!state) {
    return 'save'
  }
  if (failureKind === 'parse' || failureKind === 'read' || failureKind === 'version') {
    return failureKind
  }
  return skipReason === 'cli_not_found' ? 'not_found' : ERROR_CODE_CAUSES.get(errorCode)
}

/** One sentence when every agent failed for the same known cause; otherwise the title stands alone. */
function failureBody(failed: FailedAgentHook[], vars: { agent: string }, t: Translate) {
  const [cause, ...otherCauses] = new Set(failed.map(failureCause))
  const many = failed.length > 1
  const single = cause === 'not_found' || cause === 'version'
  if (!cause || otherCauses.length || (many && single)) {
    return null
  }
  let fileSentence: string
  switch (cause) {
    case 'save':
      return t('agentHooks.failedSave', 'Orca couldn’t save your settings.')
    case 'disk_full':
      return t('agentHooks.failedDiskFull', 'Your disk is full.')
    case 'not_found':
      return t('agentHooks.failedNotFound', 'Orca couldn’t find {{agent}} on this computer.', vars)
    case 'version':
      return t(
        'agentHooks.failedVersion',
        'This {{agent}} version doesn’t support live status.',
        vars
      )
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
  }
  const paths = failed.flatMap(({ configPath }) => configPath || [])
  if (paths.length < failed.length) {
    return null
  }
  return (
    <Trans
      i18n={i18n}
      defaults={fileSentence}
      values={vars}
      components={{ file: <CopySettingsPaths paths={paths} /> }}
    />
  )
}

const DETAILS_MAX_CHARS = 500

/** One block per agent: its name, then the code unless the detail already carries it, then the detail. */
function failureDetails(failed: FailedAgentHook[]): string | null {
  if (!failed.some(({ errorCode, detail }) => errorCode || detail?.trim())) {
    return null
  }
  const text = failed
    .map(({ agent, errorCode, detail }) =>
      [getAgentLabel(agent), errorCode && detail?.includes(errorCode) ? null : errorCode, detail]
        .filter(Boolean)
        .join('\n')
    )
    .join('\n\n')
  return text.length > DETAILS_MAX_CHARS
    ? `${text.slice(0, DETAILS_MAX_CHARS - 1).replace(/[\uD800-\uDBFF]$/, '')}…`
    : text
}

function FailedCard(failure: AgentHookFailure & { failureKey: number }): React.JSX.Element {
  const { failed, enabled, failureKey } = failure
  const t = useTranslate()
  const agent = new Intl.ListFormat(getIntlLocaleForCopy('agentHooks.liveStatusFailedTitle'), {
    type: 'conjunction'
  }).format(failed.map((entry) => getAgentLabel(entry.agent)))
  const vars = { agent, n: failed.length }
  let title = t('settings.agents.localSaveFailed', 'Agent settings could not be saved. Try again.')
  if (vars.n > 2) {
    title = enabled
      ? t(
          'agentHooks.liveStatusFailedTitleCount',
          'Couldn’t turn on live status for {{n}} agents',
          vars
        )
      : t('agentHooks.removeFailedTitleCount', 'Couldn’t remove CLI hooks for {{n}} agents', vars)
  } else if (vars.n) {
    title = enabled
      ? t('agentHooks.liveStatusFailedTitle', 'Couldn’t turn on live status for {{agent}}', vars)
      : t('agentHooks.removeFailedTitle', 'Couldn’t remove CLI hooks for {{agent}}', vars)
  }
  const body = failureBody(failed, vars, t)
  const details = body ? null : failureDetails(failed)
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
        {details ? (
          <AgentHookFailureDetails key={failureKey} text={details} onResize={remeasureFailure} />
        ) : null}
        <div className="mt-3 flex justify-end">
          <Button type="button" size="sm" onClick={() => tryAgain(failure)}>
            {t('agentHooks.tryAgain', 'Try again')}
          </Button>
        </div>
      </div>
    </div>
  )
}

// Beside the hook choice itself, these decide whether an agent's hooks are still wanted.
const ROUTE_KEYS = ['nativeChatProviders', 'agentDefaultSurface', 'disabledTuiAgents'] as const

/** Root-mounted: the notice at the first CLI launch and after a global switch to CLI, and the failures main reports. */
export function AgentHookNotices(): null {
  useEffect(() => {
    // The store holds committed settings only, so a rolled-back save changes nothing here.
    let saved = useAppStore.getState().settings
    return subscribeAppStoreKeys(['settings'], () => {
      const was = saved
      saved = useAppStore.getState().settings
      const off = saved?.agentStatusHooksEnabled === false
      const switched = off !== (was?.agentStatusHooksEnabled === false)
      // A repeated choice writes an equal record; only the phase moves by itself, at the first CLI hook.
      const [record, last] = [saved, was].map((settings) => settings?.agentHookAdmission)
      const [choice, before] = [record, last].map((from) =>
        JSON.stringify(from, ['selectedHookIds', 'autoOff'])
      )
      const phaseOnly =
        choice === before &&
        readAgentHookAdmission(saved)?.phase !== readAgentHookAdmission(was)?.phase
      const chosen = switched || (record !== last && !phaseOnly)
      if (chosen) {
        pendingEdits.clear()
        if (off) {
          dismissNotice()
        }
      }
      const [shown, now] = [shownFailure, saved]
      if (shown?.retry === 'unsaved') {
        if (chosen) {
          dismissFailure()
        }
      } else if (shown && now && (chosen || ROUTE_KEYS.some((key) => now[key] !== was?.[key]))) {
        // Main can report what this change failed to do before the store shows it, so only unwanted agents go.
        const agents = shown.failed.map(({ agent }) => agent)
        retireFailure(agents.filter((agent) => !isAgentHookEditWanted(now, agent, shown)))
      }
    })
  }, [])
  useEffect(
    () =>
      window.api.settings.onAgentHookNotice?.((notice) => {
        if (notice.kind === 'on') {
          activeNoticeClaim?.()
          let claimed = false
          const claimShown = (): boolean => {
            if (claimed) {
              return false
            }
            claimed = true
            if (activeNoticeClaim === claimShown) {
              activeNoticeClaim = null
            }
            return true
          }
          activeNoticeClaim = claimShown
          toast.custom(
            () => (
              <CliHooksOnCard
                notice={notice}
                claimShown={claimShown}
                onTurnOff={() => void setAllAgentHooks(false)}
                onDismiss={dismissNotice}
              />
            ),
            { ...CARD_TOAST, id: NOTICE_TOAST_ID, onDismiss: () => void claimShown() }
          )
          return
        }
        const { agents, enabled, origin } = notice
        const newer = [...pendingEdits]
        const failed = notice.failed.filter(({ agent }) => !newer.some((edit) => edit.has(agent)))
        settleEdit(agents, { failed, enabled, origin, retry: 'saved' })
      }),
    []
  )
  return null
}
