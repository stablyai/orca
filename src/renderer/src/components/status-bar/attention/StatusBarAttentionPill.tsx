import React, { useEffect, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, Download, Loader2, RotateCcw } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import { agentCliUpdateHostTarget } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import {
  agentCliUpdateBusy,
  agentCliUpdateStartable
} from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { appStoreActions } from '@/store/actions'
import { runAgentCliUpdateRow, type AgentCliUpdateGroup } from '../updates/AgentCliUpdateList'
import { AppUpdateFailedDialog } from '../updates/AppUpdateFailedDialog'
import {
  AppUpdateProgressLabel,
  AppUpdateProgressRing
} from '../../maintenance/update-card/AppUpdateProgress'
import {
  summarizeAttention,
  type AttentionHeadline,
  type AttentionUpdateFact
} from './attention-summary'
import type { AttentionUpdateId, AttentionUpdateNotice } from './attention-update-notices'
import {
  StatusBarAttentionPopoverBody,
  type AttentionHostRow,
  type AttentionPopoverActions
} from './StatusBarAttentionPopover'
import { useStatusBarAttention, type AttentionHost } from './use-status-bar-attention'
import { openAttentionUpdate } from './attention-open-update'
import type { RestartContinueAdmission } from '../../native-chat-recovery/offers/native-chat-restart-action-turn'

function headlineIcon(headline: AttentionHeadline): React.ReactNode {
  switch (headline.kind) {
    case 'resume':
      return <RotateCcw className="size-3" />
    case 'resuming':
      return <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
    case 'failed':
      return <AlertCircle className="size-3 text-status-warning-text" />
    case 'resumed':
      return <CheckCircle2 className="size-3 text-status-success" />
    case 'updates':
      return <Download className="size-3" />
  }
}

function headlineLabel(headline: AttentionHeadline): string {
  return headline.kind === 'resuming'
    ? `${headline.done}/${headline.total}`
    : String(headline.count)
}

function headlineAria(headline: AttentionHeadline, t: Translate): string {
  switch (headline.kind) {
    case 'resume':
      return t(
        'auto.components.status.bar.NativeChatResumeStatusSegment.labelCount',
        '{{count}} agents to resume',
        {
          count: headline.count,
          defaultValue_one: '{{count}} agent to resume'
        }
      )
    case 'resuming':
      return t(
        'auto.components.status.bar.NativeChatResumeStatusSegment.resumingProgressLabel',
        'Resuming agents {{value0}}/{{value1}}',
        { value0: headline.done, value1: headline.total }
      )
    case 'failed':
      // Why: an unconfirmed agent may still be working, so it is never called failed.
      return headline.unconfirmed
        ? t(
            'auto.components.status.bar.NativeChatResumeStatusSegment.checkLabelCount',
            '{{count}} agents to check',
            {
              count: headline.count,
              defaultValue_one: '{{count}} agent to check'
            }
          )
        : t(
            'auto.components.status.bar.NativeChatResumeStatusSegment.chatsFailedLabel',
            '{{count}} agents failed to resume',
            {
              count: headline.count,
              defaultValue_one: '{{count}} agent failed to resume'
            }
          )
    case 'resumed':
      return t(
        'auto.components.status.bar.NativeChatResumeStatusSegment.resumedLabelCount',
        '{{count}} agents resumed',
        { count: headline.count, defaultValue_one: '{{count}} agent resumed' }
      )
    case 'updates':
      return updatesAria(headline.count, headline.attention, t)
  }
}

/** Names the failure itself: "1 update needs attention", never "1 update, more waiting". */
function updatesAria(count: number, attention: number, t: Translate): string {
  if (attention >= count) {
    return t('statusBar.attention.updatesNeedAttention', '{{count}} updates need attention', {
      count,
      defaultValue_one: '{{count}} update needs attention'
    })
  }
  const updates = t('statusBar.attention.updatesCount', '{{count}} updates', {
    count,
    defaultValue_one: '{{count}} update'
  })
  if (attention === 0) {
    return updates
  }
  return t('statusBar.attention.updatesWithAttention', '{{updates}}, {{attention}}', {
    updates,
    attention: t('statusBar.attention.needAttention', '{{count}} need attention', {
      count: attention,
      defaultValue_one: '{{count}} needs attention'
    })
  })
}

/** The pill's spoken name. The dot on an agent count means other items wait; on updates it
 *  means some of those updates need the person, which the updates wording already says. */
function attentionPillAria(headline: AttentionHeadline, dot: boolean, t: Translate): string {
  const label = headlineAria(headline, t)
  return dot && headline.kind !== 'updates'
    ? t('statusBar.attention.ariaWithMore', '{{headline}}, more waiting', {
        headline: label
      })
    : label
}

/** `soleApp`: set when Orca's own update is all that waits, which the pill then names itself. */
function pillText(
  headline: AttentionHeadline,
  dot: boolean,
  soleApp: AttentionUpdateNotice | undefined,
  t: Translate
): { failedLabel: string | null; opensCard: boolean; aria: string; tooltip: string } {
  const app = soleApp?.app
  if (soleApp && app?.opensCard) {
    return { failedLabel: null, opensCard: true, aria: soleApp.tooltip, tooltip: soleApp.tooltip }
  }
  const failedLabel = soleApp && app?.phase === 'failed' && app.version ? soleApp.status : null
  return {
    failedLabel,
    opensCard: false,
    aria: failedLabel ?? attentionPillAria(headline, dot, t),
    tooltip:
      headline.kind === 'updates'
        ? t('statusBar.attention.updates', 'Updates')
        : t('statusBar.attention.agents', 'Agents')
  }
}

export type StatusBarAttentionInput = Readonly<{
  hosts: readonly AttentionHostRow[]
  notices: readonly AttentionUpdateNotice[]
  cliGroups: readonly AgentCliUpdateGroup[]
  cliFact: AttentionUpdateFact | null
}>

/** What the pill does when a row is pressed. Resume and Retry report what the computer's
 *  occurrence did with the action; the pill closes only when it was taken. */
export type StatusBarAttentionHandlers = Readonly<{
  onOpen: () => void
  onShowHost: (key: string) => void
  onResumeHost: (key: string) => RestartContinueAdmission
  onRetryHost: (key: string) => RestartContinueAdmission
  /** One admission per computer that had agents to resume, so none is skipped silently. */
  onResumeAll: () => readonly HostAdmission[]
  onOpenUpdate: (id: AttentionUpdateId) => void
  onUpdateCli: AttentionPopoverActions['onUpdateCli']
  onUpdateAllClis: () => void
  onRetryFailedClis: () => void
}>

export type HostAdmission = Readonly<{ key: string; admission: RestartContinueAdmission }>

/** Refused computers, each with the revision it had then; a later publication (the other action
 *  settling, or the occurrence being replaced) ends its Busy mark. */
const NO_BUSY: ReadonlyMap<string, string> = new Map()

/** A repeated Enter must never activate a different update when the focused action disappears. */
function keepFocusInside(content: HTMLElement | null, last: HTMLElement | null): void {
  const active = document.activeElement
  if (!content || (active !== document.body && !(active === last && last?.matches(':disabled')))) {
    return
  }
  if (last && content.contains(last) && !last.matches(':disabled')) {
    last.focus()
    return
  }
  content.focus()
}

function useRetryBlocked(
  install: boolean,
  groups: readonly AgentCliUpdateGroup[],
  setOpen: (open: boolean) => void
): boolean {
  const retryingVersion = useAppStoreKey('updateRetryVersion')
  // The finished download has its own notice; the panel that asked for it is done.
  useEffect(() => {
    const closeWhenReady = (): void => {
      const status = useAppStore.getState().updateStatus
      if (
        (status.state === 'downloaded' && status.version === retryingVersion) ||
        (status.state === 'error' && status.recovery?.version === retryingVersion)
      ) {
        setOpen(false)
      }
    }
    return retryingVersion ? subscribeAppStoreKeys(['updateStatus'], closeWhenReady) : undefined
  }, [retryingVersion, setOpen])
  return install
    ? groups.some((group) => group.hostKey === '' && group.rows.some(agentCliUpdateBusy))
    : retryingVersion !== null
}

function OpenablePill({
  input,
  headline,
  dot,
  handlers
}: {
  input: StatusBarAttentionInput
  headline: AttentionHeadline
  dot: boolean
  handlers: StatusBarAttentionHandlers
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  // Computers that refused a Resume or Retry while this popover was open.
  const [refused, setRefused] = useState<ReadonlyMap<string, string>>(NO_BUSY)
  const contentRef = useRef<HTMLDivElement>(null)
  const busy = new Set(
    input.hosts.filter((host) => refused.get(host.key) === host.revision).map((host) => host.key)
  )
  const lastFocused = useRef<HTMLElement | null>(null)
  const appNotice = input.notices.find((notice) => notice.app)
  const app = appNotice?.app
  const [shownFailure, setShownFailure] = useState<object | null>(null)
  const appFailure = app?.failure?.source === shownFailure ? app?.failure : null
  // A failure dialog opened from a row closes back onto that row.
  const cliModalOpen = useAppStoreKey('activeModal', (activeModal) => activeModal !== 'none')
  const modalOpen = cliModalOpen || Boolean(appFailure)
  // Runs after rows re-render, which may remove the focused button.
  useEffect(() => {
    if (open) {
      keepFocusInside(contentRef.current, lastFocused.current)
    }
  })
  useEffect(() => {
    if (!open || modalOpen) {
      return
    }
    // After the dialog's own focus restore, which runs on a timer as it unmounts.
    const timer = window.setTimeout(() => keepFocusInside(contentRef.current, lastFocused.current))
    return () => window.clearTimeout(timer)
  }, [open, modalOpen])
  const setPopoverOpen = (next: boolean): void => {
    setOpen(next)
    setShownFailure(null)
    setRefused(NO_BUSY)
    appStoreActions.endUpdateRetry()
    if (next) {
      // The popover owns focus now; an earlier hover or focus must not reopen the tooltip.
      setTooltipOpen(false)
    }
  }
  const closing =
    <A extends unknown[]>(run: (...args: A) => void) =>
    (...args: A): void => {
      setPopoverOpen(false)
      run(...args)
    }
  // Closes only when every computer took it; a busy one keeps the popover open and says so.
  const settle = (admissions: readonly HostAdmission[]): void => {
    const busyKeys = admissions.filter((entry) => entry.admission === 'busy')
    if (busyKeys.length === 0 && admissions.some((entry) => entry.admission === 'accepted')) {
      setPopoverOpen(false)
      return
    }
    const next = new Map(refused)
    for (const { key } of busyKeys) {
      const host = input.hosts.find((candidate) => candidate.key === key)
      if (host) {
        next.set(key, host.revision)
      }
    }
    setRefused(next)
  }
  const appRetryBlocked = useRetryBlocked(
    app?.failure?.phase === 'install',
    input.cliGroups,
    setOpen
  )
  const actions: AttentionPopoverActions = {
    onShowHost: closing(handlers.onShowHost),
    onResumeHost: (key) => settle([{ key, admission: handlers.onResumeHost(key) }]),
    onRetryHost: (key) => settle([{ key, admission: handlers.onRetryHost(key) }]),
    onResumeAll: () => settle(handlers.onResumeAll()),
    onOpenUpdate: closing(handlers.onOpenUpdate),
    // Updating a CLI keeps the list open, as its own popover did, so progress stays in view.
    onUpdateCli: handlers.onUpdateCli,
    onUpdateAllClis: handlers.onUpdateAllClis,
    onRetryFailedClis: handlers.onRetryFailedClis,
    onRetryApp: appRetryBlocked
      ? null
      : (failure) => {
          setShownFailure(null)
          if (failure.phase === 'install') {
            appStoreActions.requestUpdateInstall()
          } else {
            appStoreActions.retryUpdateDownload(failure.version)
          }
        },
    onShowAppFailure: (failure) => setShownFailure(failure.source)
  }
  const soleApp = headline.kind === 'updates' && headline.count === 1 ? app : undefined
  const downloadingVersion =
    soleApp?.phase === 'downloading' && !soleApp.automatic ? soleApp.version : null
  const downloadLabel = downloadingVersion && (
    <AppUpdateProgressLabel version={downloadingVersion} />
  )
  const { failedLabel, opensCard, aria, tooltip } = pillText(
    headline,
    dot,
    soleApp ? appNotice : undefined,
    t
  )
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next && opensCard) {
          handlers.onOpenUpdate('app')
          return
        }
        if (next) {
          handlers.onOpen()
        }
        setPopoverOpen(next)
      }}
    >
      {/* Always controlled; it stays closed while the popover is open, so the two never overlap. */}
      <Tooltip open={tooltipOpen && !open} onOpenChange={setTooltipOpen}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-status-bar-attention=""
              {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
              // Why -ms-1: keeps the strip's 12px item gap rather than the bar's 16px.
              className={cn(
                '-ms-1 inline-flex h-[18px] shrink-0 cursor-pointer items-center gap-1 rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-foreground/10',
                opensCard ? 'px-1' : !downloadingVersion && 'bg-foreground/[0.06] px-1.5'
              )}
              aria-haspopup={opensCard ? undefined : 'dialog'}
              aria-label={downloadingVersion ? undefined : aria}
            >
              <span className="relative inline-flex">
                {downloadingVersion ? <AppUpdateProgressRing /> : headlineIcon(headline)}
                {dot ? (
                  // Why: warning-text, not warning, keeps 3:1 against the light bar.
                  <span
                    aria-hidden
                    data-attention-dot=""
                    className="pointer-events-none absolute -end-0.5 -top-0.5 size-1.5 rounded-full bg-status-warning-text ring-1 ring-background"
                  />
                ) : null}
              </span>
              {opensCard ? null : (
                <span
                  className={cn(
                    'text-2xs tabular-nums text-foreground',
                    failedLabel && 'font-medium',
                    downloadingVersion && 'sr-only'
                  )}
                >
                  {downloadLabel ?? failedLabel ?? headlineLabel(headline)}
                </span>
              )}
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {downloadLabel ?? tooltip}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        ref={contentRef}
        tabIndex={-1}
        // The panel, not its first button: a repeated Enter on the pill must not start an update.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          contentRef.current?.focus()
        }}
        onFocusCapture={(event) => {
          if (event.target instanceof HTMLElement) {
            lastFocused.current = event.target
          }
        }}
        // A CLI's failure dialog opens over the popover; it stays open underneath, so closing the
        // dialog returns focus to the row that opened it.
        onInteractOutside={(event) => {
          if (
            event.target instanceof Element &&
            event.target.closest('[role="dialog"], [role="alertdialog"]')
          ) {
            event.preventDefault()
          }
        }}
        {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
        tone="panel"
        wheelScroll
        side="top"
        align="end"
        sideOffset={6}
        aria-label={t('statusBar.attention.popoverLabel', 'Agents and updates')}
        // Hidden, not closed, under a dialog it opened, so the dialog is never covered.
        className={`w-[300px] max-w-[calc(100vw-1rem)] ${modalOpen ? 'invisible' : ''}`}
      >
        {/* Why a wrapper: the popover owns its own styling; the scroll box lives inside it. */}
        <div className="max-h-[min(32rem,var(--radix-popover-content-available-height))] overflow-y-auto scrollbar-sleek">
          <StatusBarAttentionPopoverBody
            hosts={input.hosts}
            notices={input.notices}
            cliGroups={input.cliGroups}
            busy={busy}
            actions={actions}
          />
        </div>
      </PopoverContent>
      {appFailure ? (
        <AppUpdateFailedDialog
          failure={appFailure}
          retryDisabled={appRetryBlocked}
          onRetry={() => actions.onRetryApp?.(appFailure)}
          onClose={() => setShownFailure(null)}
        />
      ) : null}
    </Popover>
  )
}

/** One pill at the bar's right edge: the most pressing agent count, a dot for anything else.
 *  Nothing renders when nothing waits, which also drops the popover's open state, so new
 *  attention never reopens it on its own. */
export function StatusBarAttentionPillPresenter({
  input,
  handlers
}: {
  input: StatusBarAttentionInput
  handlers: StatusBarAttentionHandlers
}): React.JSX.Element | null {
  const { headline, dot } = summarizeAttention(
    input.hosts.map((host) => host.summary),
    input.cliFact ? [...input.notices, input.cliFact] : input.notices
  )
  return headline ? (
    <OpenablePill input={input} headline={headline} dot={dot} handlers={handlers} />
  ) : null
}

function startHost(
  host: AttentionHost | undefined,
  pick: (summary: AttentionHost['summary']) => readonly string[]
): RestartContinueAdmission {
  return host ? host.store.startNativeChatRestartContinue(pick(host.summary)) : 'gone'
}

/** Each row runs the action its old status item had. Also drives the real-occurrence fixture. */
export function attentionHandlers(
  hosts: readonly AttentionHost[],
  cliGroups: readonly AgentCliUpdateGroup[]
): StatusBarAttentionHandlers {
  const hostByKey = (key: string) => hosts.find((host) => host.key === key)
  return {
    // A CLI the user updated in a terminal clears once its host is asked again.
    onOpen: () => {
      const { checkAgentCliUpdatesOnOpen } = useAppStore.getState()
      for (const group of cliGroups) {
        void checkAgentCliUpdatesOnOpen(agentCliUpdateHostTarget(group.hostKey))
      }
    },
    onShowHost: (key) => void hostByKey(key)?.store.reopenNativeChatRestartOffer(),
    // The occurrence itself says whether it took the action; it never queues or re-sends one.
    onResumeHost: (key) => startHost(hostByKey(key), (summary) => summary.pendingIds),
    onRetryHost: (key) => startHost(hostByKey(key), (summary) => summary.retryIds),
    // Every computer with agents to resume gets exactly one attempt.
    onResumeAll: () =>
      hosts
        .filter((host) => host.summary.pendingIds.length > 0)
        .map((host) => ({
          key: host.key,
          admission: startHost(host, (summary) => summary.pendingIds)
        })),
    onOpenUpdate: (id) => openAttentionUpdate(id),
    onUpdateCli: runAgentCliUpdateRow,
    onUpdateAllClis: () => {
      cliGroups
        .flatMap((group) => group.rows)
        .filter((row) => agentCliUpdateStartable(row) && row.run?.phase !== 'failed')
        .forEach(runAgentCliUpdateRow)
    },
    onRetryFailedClis: () => {
      cliGroups
        .flatMap((group) => group.rows)
        .filter((row) => row.run?.phase === 'failed' && !row.update?.message)
        .forEach(runAgentCliUpdateRow)
    }
  }
}

/** Replaces the resume and update status items. */
export function StatusBarAttentionPill(): React.JSX.Element | null {
  const attention = useStatusBarAttention()
  return (
    <StatusBarAttentionPillPresenter
      input={attention}
      handlers={attentionHandlers(attention.hosts, attention.cliGroups)}
    />
  )
}
