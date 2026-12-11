// A cloud bot's runs, newest first: title, where it came from, its phase and whether it needs you.
import React from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { useNow } from '@/lib/window-activity/use-now'
import type { RunSummary } from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import { CloudBotPhaseBadge } from './CloudBotPhaseBadge'

export function CloudBotRunsList({
  runs,
  onOpen,
  now: pinnedNow
}: {
  runs: readonly RunSummary[]
  onOpen: (run: RunSummary) => void
  /** Fixtures pin the clock. */
  now?: number
}): React.JSX.Element {
  const t = useTranslate()
  const clock = useNow(60_000, pinnedNow === undefined)
  const now = pinnedNow ?? clock
  const locale = useIntlLocale()
  if (runs.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        {t('cloudBots.runs.empty', 'No runs yet. Ask the bot above, or mention it in Slack.')}
      </p>
    )
  }
  return (
    <ul className="-mx-2">
      {runs.map((run) => (
        <li key={run.runId}>
          <button
            type="button"
            onClick={() => onOpen(run)}
            className="flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left outline-none hover:bg-accent/60 focus-visible:bg-accent/60"
          >
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1.5">
                {run.needsMe ? (
                  <span
                    aria-label={t('cloudBots.runs.needsYou', 'Needs you')}
                    className="size-1.5 shrink-0 rounded-full bg-status-warning"
                  />
                ) : null}
                <span className="truncate text-sm">
                  {run.title ?? run.outcomeSummary ?? t('cloudBots.runs.untitled', 'Untitled run')}
                </span>
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {run.repoFullName} · {formatUiRelativeTime(run.createdAt - now, locale)}
              </span>
            </span>
            <CloudBotPhaseBadge phase={run.phase} />
          </button>
        </li>
      ))}
    </ul>
  )
}
