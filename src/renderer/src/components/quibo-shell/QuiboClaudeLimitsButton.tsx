import type React from 'react'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { claudeLimitsAge, claudeLimitText, claudeLimitWindows } from './quibo-claude-limits'
import type { QuiboClaudeLimits } from './quibo-shell-types'

/** The Claude limits of one computer's account; a reading that is not current says its age. */
export function QuiboClaudeLimitsButton({
  limits,
  computerName,
  className,
  onOpenAccounts
}: {
  limits: QuiboClaudeLimits
  computerName: string
  className: string
  onOpenAccounts: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const windows = claudeLimitWindows(limits, t)
  if (windows.length === 0) {
    return null
  }
  const known = windows.filter(({ percent }) => percent !== null)
  const age = claudeLimitsAge(limits, t)
  const short = known.map(({ id, percent }) =>
    id === 'five-hour'
      ? t('quibo.shell.statusBar.claudeFiveHour', '<strong>{{fiveHour}}%</strong> 5h', {
          fiveHour: percent
        })
      : t('quibo.shell.statusBar.claudeWeek', '{{week}}% 7d', { week: percent })
  )
  const text =
    known.length === 0
      ? t('quibo.shell.statusBar.claudeOld', 'Claude limits {{read}}', { read: age })
      : [...short, limits.old ? age : null].filter(Boolean).join(' · ')
  return (
    <button
      type="button"
      data-testid="quibo-claude-limits"
      onClick={onOpenAccounts}
      title={[
        t('quibo.shell.costs.quotaAccount', 'Claude account in use on {{computer}}', {
          computer: computerName
        }),
        ...windows.map((window) => `${window.label}: ${claudeLimitText(window, limits, t)}`),
        t('quibo.shell.statusBar.openAccounts', 'Open AI Provider Accounts')
      ].join('\n')}
      className={className}
    >
      <span
        className={`size-1.5 shrink-0 rounded-full ${limits.old || known.length === 0 ? 'bg-[#6e6e77]' : 'bg-[#34d399]'}`}
      />
      <span className="truncate">
        <Trans
          i18n={i18n}
          defaults={text}
          components={{ strong: <strong className="font-medium text-[#a1a1aa]" /> }}
        />
      </span>
    </button>
  )
}
