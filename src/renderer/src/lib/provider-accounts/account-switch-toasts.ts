import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { joinSentences } from '#shared/text/sentence-joining'
import { INLINE_ACTION_CLASS_NAMES, TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'
import type { ClaudeHostRunningSessionsMove } from '#shared/agent-accounts/managed-account-types'
import type { AgentHeldForUnsentTextEvent } from '#shared/agent-accounts/usage-limited-switch'
import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  getNotificationWorkspaceLabels,
  workspaceNameOnHost
} from '@/attention/notification-workspace-labels'
import type { AccountSwitchCopy } from './account-switch-copy'

/** Asks the server to restart the sessions it left running under Ask; resolves with what it did. */
export type RestartHostSessions = () => Promise<ClaudeHostRunningSessionsMove | undefined>

export function dismissHostAskToast(toastId: string): void {
  toast.dismiss(toastId)
}

/** Says what a server did with its own running terminals after a switch. `toastId` lets a later
 *  switch replace this one's Ask. */
export function announceHostAccountMove(
  copy: AccountSwitchCopy,
  move: ClaudeHostRunningSessionsMove | undefined,
  labels: { previous: string; next: string },
  restart?: RestartHostSessions,
  toastId?: string
): 'show-confirmation' | 'handled' {
  if (move && move.restarting > 0) {
    announceAccountRestart(copy, move.restarting, labels.next, move.notMoved, undefined, move.fresh)
    return 'handled'
  }
  if (move?.canRestart && restart) {
    askHostRestart(
      copy,
      move.canRestart,
      labels.previous,
      () => {
        void restart().then(
          (moved) => announceHostAccountMove(copy, moved, labels),
          (error: unknown) => {
            console.error(`[${copy.agent}-account-switch] server restart failed:`, error)
            toast.error(copy.updateFailed)
          }
        )
      },
      toastId
    )
    return 'handled'
  }
  if (move && move.notMoved > 0) {
    warnStrandedAccountSessions(copy, move.notMoved, labels.previous)
  }
  return 'show-confirmation'
}

/** Why a toast: the server left these running because the setting is Ask, and only here can it be answered. */
function askHostRestart(
  copy: AccountSwitchCopy,
  count: number,
  previous: string,
  restart: () => void,
  toastId?: string
): void {
  toast.warning(copy.hostAsk(count, previous), {
    ...(toastId ? { id: toastId } : {}),
    description: translate(
      'accounts.claude.switchSessions.hostAskDescription',
      'Restarting stops any work in progress.'
    ),
    classNames: INLINE_ACTION_CLASS_NAMES,
    action: {
      label: translate('accounts.claude.switchSessions.hostAskRestart', 'Restart'),
      onClick: restart
    }
  })
}

/** Which accounts a switch no one made in this window went between, and where it came from. */
export function switchedElsewhereNote(previous: string, next: string): string {
  return translate(
    'accounts.claude.switchSessions.switchedElsewhere',
    'Switched from {{previous}} to {{next}} on the command line or another device.',
    { previous, next }
  )
}

export function heldUnsentNote(count: number, previous: string): string {
  return count === 1
    ? translate(
        'accounts.claude.switchSessions.heldUnsentOne',
        '1 session may have unsent text and stayed on {{previous}}.',
        { previous }
      )
    : translate(
        'accounts.claude.switchSessions.heldUnsentOther',
        '{{count}} sessions may have unsent text and stayed on {{previous}}.',
        { count, previous }
      )
}

/** Name the sessions left behind and offer the same list, without the ones already restarting. */
export function announceAccountRestart(
  copy: AccountSwitchCopy,
  count: number,
  account: string,
  others: number,
  review?: () => void,
  /** Of `count`, those starting a new conversation because Orca doesn't know theirs. */
  fresh = 0,
  switchNote?: string
): void {
  const title = copy.restarting(count, account)
  const notes = [
    switchNote,
    fresh > 0 ? copy.freshRestarts?.(fresh) : undefined,
    others === 0
      ? undefined
      : others === 1
        ? translate('accounts.claude.switchSessions.notMovedOne', "1 other session wasn't moved.")
        : translate(
            'accounts.claude.switchSessions.notMovedOther',
            "{{count}} other sessions weren't moved.",
            { count: others }
          )
  ].filter((note): note is string => Boolean(note))
  if (notes.length === 0) {
    toast.success(title)
    return
  }
  toast.success(title, {
    description: joinSentences(notes),
    // A server's sessions have no rows here to review.
    ...(review && others > 0 ? reviewAction(review) : {})
  })
}

function reviewAction(review: () => void) {
  return {
    classNames: INLINE_ACTION_CLASS_NAMES,
    action: {
      label: translate('accounts.claude.switchSessions.review', 'Review'),
      onClick: review
    }
  }
}

/** Why a toast: nothing else moved, so no dialog lists the sessions Orca couldn't restart. */
export function warnStrandedAccountSessions(
  copy: AccountSwitchCopy,
  count: number,
  previous: string,
  review?: () => void
): void {
  toast.warning(copy.stranded(count, previous), review ? reviewAction(review) : undefined)
}

/** Why a desktop switch left sessions running. `count` includes any that are both. */
export function heldBusyOrFreshNote(count: number, busyCount: number, freshCount: number): string {
  return busyCount > 0 && freshCount > 0
    ? translate(
        'accounts.claude.switchSessions.heldBusyAndFresh',
        '{{count}} sessions stayed running ({{busy}} working, {{fresh}} would start a new chat).',
        { count, busy: busyCount, fresh: freshCount }
      )
    : busyCount > 0
      ? busyCount === 1
        ? translate(
            'accounts.claude.switchSessions.heldBusyOne',
            '1 session is working and stayed running.'
          )
        : translate(
            'accounts.claude.switchSessions.heldBusyOther',
            '{{count}} sessions are working and stayed running.',
            { count: busyCount }
          )
      : freshCount === 1
        ? translate(
            'accounts.claude.switchSessions.heldFreshOne',
            '1 session has no saved chat to resume and stayed running.'
          )
        : translate(
            'accounts.claude.switchSessions.heldFreshOther',
            '{{count}} sessions have no saved chat to resume and stayed running.',
            { count: freshCount }
          )
}

/** Non-blocking toast for sessions left running because they are busy, can't resume or hold unsent text. */
export function announceHeldAccountSessions(args: {
  copy: AccountSwitchCopy
  nextAccountLabel: string
  switchNote?: string
  restartedCount: number
  heldCount: number
  heldNote: string
  otherNotMoved?: number
  review?: () => void
  toastId: string
  onRestartNow: () => void
}): void {
  const {
    copy,
    nextAccountLabel,
    restartedCount,
    heldCount,
    heldNote,
    otherNotMoved = 0,
    review,
    toastId
  } = args
  const title =
    restartedCount > 0
      ? copy.restarting(restartedCount, nextAccountLabel)
      : translate('accounts.claude.switchSessions.title', 'Switched to {{account}}', {
          account: nextAccountLabel
        })
  const otherNote =
    otherNotMoved === 0
      ? undefined
      : otherNotMoved === 1
        ? translate('accounts.claude.switchSessions.notMovedOne', "1 other session wasn't moved.")
        : translate(
            'accounts.claude.switchSessions.notMovedOther',
            "{{count}} other sessions weren't moved.",
            { count: otherNotMoved }
          )
  const description = joinSentences(
    [args.switchNote, heldNote, otherNote].filter((note): note is string => Boolean(note))
  )
  const actionLabel =
    heldCount === 1
      ? translate('accounts.claude.switchSessions.restartNowOne', 'Restart now')
      : translate('accounts.claude.switchSessions.restartNowOther', 'Restart {{count}}', {
          count: heldCount
        })
  const showReview = review && otherNotMoved > 0
  toast.success(title, {
    id: toastId,
    // Keep the action reachable until acted on, dismissed, or replaced by a later switch.
    duration: Number.POSITIVE_INFINITY,
    description,
    classNames: showReview ? TRAILING_ACTIONS_CLASS_NAMES : INLINE_ACTION_CLASS_NAMES,
    action: {
      label: actionLabel,
      onClick: args.onRestartNow
    },
    ...(showReview
      ? {
          cancel: {
            label: translate('accounts.claude.switchSessions.review', 'Review'),
            onClick: review
          }
        }
      : {})
  })
}

export type PairedHostNotice = { hostId: ExecutionHostId; noticeId: string }

/** An agent stayed on its account because a restart could discard the text in its prompt.
 *  `from`: the paired host that said so; without it, this window's own terminal. */
export function announceAgentHeldForUnsentText(
  { agent, worktreeId }: AgentHeldForUnsentTextEvent,
  from?: PairedHostNotice
): void {
  const state = useAppStore.getState()
  const workspace = from
    ? workspaceNameOnHost(state, worktreeId, from.hostId)
    : getNotificationWorkspaceLabels(state, worktreeId).worktreeLabel
  toast.warning(
    translate('accounts.heldForUnsentText.title', "{{agent}} wasn't moved to the new account", {
      agent: tuiAgentDisplayName(agent) ?? agent
    }),
    {
      id: from?.noticeId,
      description: workspace
        ? translate(
            'accounts.heldForUnsentText.description',
            'Its prompt in {{workspace}} may have unsent text.',
            { workspace }
          )
        : translate(
            'accounts.heldForUnsentText.descriptionUnnamed',
            'Its prompt may have unsent text.'
          )
    }
  )
}
