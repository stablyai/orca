// Warns once per usage window that the selected Claude account is near its limit, so a chat does
// not stop mid-way unannounced. Reads published usage only; it never fetches.
import type {
  RateLimitState,
  RateLimitWindow
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { CLAUDE_USAGE_LIMIT_NOTICE_PERCENT } from '../../shared/agent-accounts/claude/claude-usage-limit-notice'
import {
  getManagedAccountDisplayName,
  getManagedAccountInlineLabel
} from '../../shared/agent-accounts/managed-account-display-names'
import { englishTranslate } from '../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import type { OwnerNotice } from '../runtime/push/notifications/runtime-mobile-notification-controller'

type NoticeSettings = Pick<
  GlobalSettings,
  | 'notifications'
  | 'claudeUsageLimitNotice'
  | 'claudeManagedAccounts'
  | 'managedAccountDisplayNames'
>

type NoticeWindow = 'session' | 'weekly' | 'fableWeekly'

const WINDOWS: readonly { key: NoticeWindow; percent: number }[] = [
  { key: 'session', percent: CLAUDE_USAGE_LIMIT_NOTICE_PERCENT.session },
  { key: 'weekly', percent: CLAUDE_USAGE_LIMIT_NOTICE_PERCENT.weekly },
  { key: 'fableWeekly', percent: CLAUDE_USAGE_LIMIT_NOTICE_PERCENT.weekly }
]

function accountLabel(provenance: string | undefined, settings: NoticeSettings): string | null {
  const id = /^profile:([^:]+)/.exec(provenance ?? '')?.[1]
  const account = settings.claudeManagedAccounts?.find((candidate) => candidate.id === id)
  return account
    ? getManagedAccountInlineLabel({
        email: account.email,
        displayName: getManagedAccountDisplayName(
          settings.managedAccountDisplayNames,
          'claude',
          account.id
        )
      })
    : null
}

function noticeText(
  key: NoticeWindow,
  window: RateLimitWindow,
  account: string | null
): { title: string; body: string } {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  const values = {
    account:
      account ?? translate('accounts.claude.usageLimitNotice.systemAccount', 'Your Claude login'),
    percent: Math.round(window.usedPercent),
    window:
      key === 'session'
        ? translate('accounts.claude.usageLimitNotice.session', '5-hour')
        : key === 'weekly'
          ? translate('accounts.claude.usageLimitNotice.weekly', 'weekly')
          : translate('accounts.claude.usageLimitNotice.fableWeekly', 'Fable weekly'),
    reset: window.resetDescription
  }
  return {
    title: translate('accounts.claude.usageLimitNotice.title', 'Claude is near its usage limit'),
    body: window.resetDescription
      ? translate(
          'accounts.claude.usageLimitNotice.bodyWithReset',
          '{{account}} has used {{percent}}% of its {{window}} limit. It resets {{reset}}.',
          values
        )
      : translate(
          'accounts.claude.usageLimitNotice.body',
          '{{account}} has used {{percent}}% of its {{window}} limit.',
          values
        )
  }
}

/** How long a noticed window stays quiet; `guessed` when its reading had no reset time. */
type Quiet = { until: number; guessed: boolean }

/** When the noticed window ends. A guess (no reset time at the warning) gives way to later readings:
 *  usage under the mark again, or a reset past the guess, is a new window; any other reset time
 *  replaces the guess. */
function quietDeadline(
  quiet: Map<string, Quiet>,
  id: string,
  window: RateLimitWindow,
  percent: number
): number {
  const entry = quiet.get(id)
  if (!entry?.guessed) {
    return entry?.until ?? 0
  }
  // A window open at the warning resets by the guess, so a later reset is a later window.
  if (window.usedPercent < percent || (window.resetsAt !== null && window.resetsAt > entry.until)) {
    quiet.delete(id)
    return 0
  }
  if (window.resetsAt !== null) {
    quiet.set(id, { until: window.resetsAt, guessed: false })
    return window.resetsAt
  }
  return entry.until
}

/** A usage listener; inactive accounts' readings never count, only the selected one's. */
export function createClaudeUsageLimitNotices(deps: {
  settings: () => NoticeSettings
  notify: (notice: OwnerNotice) => void
  now?: () => number
}): (state: Pick<RateLimitState, 'claude' | 'claudeTarget'>) => void {
  // When each account's noticed window resets; until then that window stays quiet.
  const quietUntil = new Map<string, Quiet>()
  return (state) => {
    const reading = state.claude
    const settings = deps.settings()
    if (
      reading?.status !== 'ok' ||
      settings.claudeUsageLimitNotice === false ||
      settings.notifications?.enabled === false
    ) {
      return
    }
    const now = deps.now?.() ?? Date.now()
    const provenance = reading.usageMetadata?.authProvenance
    const account = provenance ?? `${state.claudeTarget.runtime}:${state.claudeTarget.wslDistro}`
    for (const { key, percent } of WINDOWS) {
      const window = reading[key]
      if (!window) {
        continue
      }
      const id = `claude-usage-limit:${account}:${key}`
      // A kept snapshot past its reset is an old window, not this one.
      if (
        quietDeadline(quietUntil, id, window, percent) > now ||
        window.usedPercent < percent ||
        (window.resetsAt !== null && window.resetsAt <= now)
      ) {
        continue
      }
      quietUntil.set(
        id,
        window.resetsAt === null
          ? { until: now + window.windowMinutes * 60_000, guessed: true }
          : { until: window.resetsAt, guessed: false }
      )
      console.info('[accounts] Claude usage limit notice', {
        window: key,
        percent: Math.round(window.usedPercent)
      })
      deps.notify({ id, ...noticeText(key, window, accountLabel(provenance, settings)) })
    }
  }
}
