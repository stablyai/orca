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

/** A usage listener; inactive accounts' readings never count, only the selected one's. */
export function createClaudeUsageLimitNotices(deps: {
  settings: () => NoticeSettings
  notify: (notice: OwnerNotice) => void
  now?: () => number
}): (state: Pick<RateLimitState, 'claude' | 'claudeTarget'>) => void {
  // When each account's noticed window resets; until then that window stays quiet.
  const quietUntil = new Map<string, number>()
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
      const id = `claude-usage-limit:${account}:${key}`
      // A kept snapshot past its reset is an old window, not this one.
      if (
        !window ||
        window.usedPercent < percent ||
        (window.resetsAt !== null && window.resetsAt <= now) ||
        (quietUntil.get(id) ?? 0) > now
      ) {
        continue
      }
      quietUntil.set(id, window.resetsAt ?? now + window.windowMinutes * 60_000)
      console.info('[accounts] Claude usage limit notice', {
        window: key,
        percent: Math.round(window.usedPercent)
      })
      deps.notify({ id, ...noticeText(key, window, accountLabel(provenance, settings)) })
    }
  }
}
