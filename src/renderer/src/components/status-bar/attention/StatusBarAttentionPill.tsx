import React, { useState } from 'react'
import { AlertCircle, CheckCircle2, Download, Loader2, RotateCcw } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { agentCliUpdateHostTarget } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import { agentCliUpdateStartable } from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import { requestSkillFreshnessUpdateDialog } from '../../skills/freshness/skill-freshness-update-dialog'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { runAgentCliUpdateRow, type AgentCliUpdateGroup } from '../updates/AgentCliUpdateList'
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
export function attentionPillAria(headline: AttentionHeadline, dot: boolean, t: Translate): string {
  const label = headlineAria(headline, t)
  return dot && headline.kind !== 'updates'
    ? t('statusBar.attention.ariaWithMore', '{{headline}}, more waiting', {
        headline: label
      })
    : label
}

export type StatusBarAttentionInput = Readonly<{
  hosts: readonly AttentionHostRow[]
  notices: readonly AttentionUpdateNotice[]
  cliGroups: readonly AgentCliUpdateGroup[]
  cliFact: AttentionUpdateFact | null
}>

/** What the pill does when a row is pressed. Resume and Retry say whether the computer took the
 *  action; the pill closes only then, and otherwise marks that computer busy. */
export type StatusBarAttentionHandlers = Readonly<{
  onOpen: () => void
  onShowHost: (key: string) => void
  onResumeHost: (key: string) => boolean
  onRetryHost: (key: string) => boolean
  /** Returns the computers that refused, so none is skipped silently. */
  onResumeAll: () => readonly string[]
  onOpenUpdate: (id: AttentionUpdateId) => void
  onUpdateCli: AttentionPopoverActions['onUpdateCli']
  onUpdateAllClis: () => void
}>

const NO_BUSY: ReadonlySet<string> = new Set()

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
  const [busy, setBusy] = useState<ReadonlySet<string>>(NO_BUSY)
  const setPopoverOpen = (next: boolean): void => {
    setOpen(next)
    setBusy(NO_BUSY)
  }
  const closing =
    <A extends unknown[]>(run: (...args: A) => void) =>
    (...args: A): void => {
      setPopoverOpen(false)
      run(...args)
    }
  const settle = (refused: readonly string[]): void => {
    if (refused.length === 0) {
      setPopoverOpen(false)
    } else {
      setBusy(new Set(refused))
    }
  }
  const actions: AttentionPopoverActions = {
    onShowHost: closing(handlers.onShowHost),
    onResumeHost: (key) => settle(handlers.onResumeHost(key) ? [] : [key]),
    onRetryHost: (key) => settle(handlers.onRetryHost(key) ? [] : [key]),
    onResumeAll: () => settle(handlers.onResumeAll()),
    onOpenUpdate: closing(handlers.onOpenUpdate),
    // Updating a CLI keeps the list open, as its own popover did, so progress stays in view.
    onUpdateCli: handlers.onUpdateCli,
    onUpdateAllClis: handlers.onUpdateAllClis
  }
  const aria = attentionPillAria(headline, dot, t)
  const tooltip =
    headline.kind === 'updates'
      ? t('statusBar.attention.updates', 'Updates')
      : t('statusBar.attention.agents', 'Agents')
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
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
              // Why -ml-1: keeps the strip's 12px item gap rather than the bar's 16px.
              className="-ml-1 inline-flex h-[18px] shrink-0 cursor-pointer items-center gap-1 rounded-full bg-foreground/[0.06] px-1.5 text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-foreground/10"
              aria-label={aria}
            >
              <span className="relative inline-flex">
                {headlineIcon(headline)}
                {dot ? (
                  // Why: warning-text, not warning, keeps 3:1 against the light bar.
                  <span
                    aria-hidden
                    data-attention-dot=""
                    className="pointer-events-none absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-status-warning-text ring-1 ring-[var(--bg-titlebar,var(--card))]"
                  />
                ) : null}
              </span>
              <span className="text-2xs tabular-nums text-foreground">
                {headlineLabel(headline)}
              </span>
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {tooltip}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
        side="top"
        align="end"
        sideOffset={6}
        aria-label={t('statusBar.attention.popoverLabel', 'Agents and updates')}
        className="w-80 max-w-[calc(100vw-1rem)]"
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

function openUpdate(id: AttentionUpdateId): void {
  const state = useAppStore.getState()
  if (id === 'app') {
    state.setUpdateCardCollapsed(false)
  } else if (id === 'servers') {
    state.setRemoteServerUpdateDialogOpen(true)
  } else {
    requestSkillFreshnessUpdateDialog()
  }
}

function startHost(
  host: AttentionHost | undefined,
  pick: (summary: AttentionHost['summary']) => readonly string[]
): boolean {
  return host ? host.store.startNativeChatRestartContinue(pick(host.summary)) : false
}

/** Starts every computer's pending resume once; returns those whose occurrence refused. */
export function resumeAllHosts(hosts: readonly AttentionHost[]): readonly string[] {
  return hosts
    .filter((host) => host.summary.pendingIds.length > 0)
    .filter((host) => !startHost(host, (summary) => summary.pendingIds))
    .map((host) => host.key)
}

/** Replaces the resume and update status items; each row runs the action its item had. */
export function StatusBarAttentionPill(): React.JSX.Element | null {
  const attention = useStatusBarAttention()
  const { hosts, cliGroups } = attention
  const hostByKey = (key: string) => hosts.find((host) => host.key === key)
  const handlers: StatusBarAttentionHandlers = {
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
    onResumeAll: () => resumeAllHosts(hosts),
    onOpenUpdate: openUpdate,
    onUpdateCli: runAgentCliUpdateRow,
    onUpdateAllClis: () => {
      cliGroups
        .flatMap((group) => group.rows)
        .filter(agentCliUpdateStartable)
        .forEach(runAgentCliUpdateRow)
    }
  }
  return <StatusBarAttentionPillPresenter input={attention} handlers={handlers} />
}
