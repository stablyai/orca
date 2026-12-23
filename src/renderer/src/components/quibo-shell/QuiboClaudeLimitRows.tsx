import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { claudeLimitText, claudeLimitWindows } from './quibo-claude-limits'
import { HealthBar } from './QuiboHealthBar'
import type { QuiboClaudeLimits } from './quibo-shell-types'

/** The limits belong to an account, not to an organisation, so this says whose they are. */
export function QuiboClaudeLimitRows({ limits }: { limits: QuiboClaudeLimits }): React.JSX.Element {
  const t = useTranslate()
  const windows = claudeLimitWindows(limits, t)
  if (windows.length === 0) {
    return (
      <p data-testid="claude-limits" className="text-2xs text-muted-foreground">
        {t('quibo.shell.limits.unknown', 'Claude limits of this computer: unknown')}
      </p>
    )
  }
  return (
    <div data-testid="claude-limits" className="flex flex-col gap-3">
      {windows.map((window) => (
        <HealthBar
          key={window.id}
          label={window.label}
          value={claudeLimitText(window, limits, t)}
          percent={window.percent ?? 0}
          muted={Boolean(limits.old) || window.percent === null}
        />
      ))}
      <p className="text-2xs text-muted-foreground">
        {t(
          'quibo.shell.limits.account',
          'Limits of the Claude account in use on this computer, for every organisation.'
        )}
      </p>
    </div>
  )
}
