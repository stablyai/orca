import { useNow } from '@/lib/window-activity/use-now'
import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { AgentEntry } from './activity-inbox-agent-entries'
import { readActivityDecision } from './activity-decision'

type OpenThread = (thread: AgentPaneThread) => void

function DecisionRow({
  thread,
  decision,
  onOpen
}: {
  thread: AgentPaneThread
  decision: NonNullable<ReturnType<typeof readActivityDecision>>
  onOpen: OpenThread
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [later, setLater] = useState(false)
  const [showEvidence, setShowEvidence] = useState(false)
  const entry = thread.currentAgentEntry
  const [expired, setExpired] = useState(false)
  function openSource(): void {
    if (!entry || readActivityDecision(entry, Date.now())?.version !== decision.version) {
      setExpired(true)
      return
    }
    onOpen(thread)
  }
  return (
    <li className="space-y-1 border-t px-3 py-2 text-xs wrap-anywhere">
      <div className="text-muted-foreground">
        {thread.worktree.displayName} · {thread.paneTitle} ·{' '}
        {new Date(entry?.stateStartedAt ?? thread.latestTimestamp).toLocaleString(locale)}
      </div>
      {entry?.orcaSessionId && (
        <div className="select-text text-muted-foreground">{entry.orcaSessionId}</div>
      )}
      {decision.questions.map(({ question, options }, index) => (
        <div key={index} className="select-text">
          <p
            className={later ? 'truncate text-muted-foreground' : 'whitespace-pre-wrap font-medium'}
          >
            {question}
          </p>
          {!later && options.length > 0 && (
            <ul className="list-disc ps-4 text-muted-foreground">
              {options.map(({ label, description }, i) => (
                <li key={i}>
                  {label}
                  {description && ` — ${description}`}
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
      {expired ? (
        <p role="status">
          {t('activity.decisions.stale', 'Status expired. Verify in the source conversation.')}
        </p>
      ) : (
        <div className="flex flex-wrap gap-1">
          {!later && (
            <Button size="xs" variant="outline" onClick={openSource}>
              {t('activity.decisions.open', 'Discuss or reply in source')}
            </Button>
          )}
          <Button size="xs" variant="ghost-inset" onClick={() => setLater(!later)}>
            {later
              ? t('activity.decisions.restore', 'Review now')
              : t('activity.decisions.later', 'Later')}
          </Button>
          <Button size="xs" variant="ghost-inset" onClick={() => setShowEvidence(!showEvidence)}>
            {showEvidence
              ? t('activity.decisions.hideEvidence', 'Hide basis')
              : t('activity.decisions.evidence', 'View basis')}
          </Button>
        </div>
      )}
      {showEvidence && !expired && (
        <details open className="rounded border px-2 py-1 text-[11px] text-muted-foreground">
          <summary className="cursor-pointer">
            {t('activity.decisions.evidenceTitle', 'Decision request basis')}
          </summary>
          <dl className="mt-1 space-y-1">
            <div>
              <dt className="font-medium">{t('activity.decisions.tool', 'Source')}</dt>
              <dd>{decision.evidence.toolName}</dd>
            </div>
            <div>
              <dt className="font-medium">{t('activity.decisions.version', 'Version')}</dt>
              <dd className="break-all select-text">{decision.version}</dd>
            </div>
            <div>
              <dt className="font-medium">{t('activity.decisions.prompt', 'Original request')}</dt>
              <dd className="whitespace-pre-wrap break-words select-text">
                {decision.evidence.prompt}
              </dd>
            </div>
          </dl>
        </details>
      )}
    </li>
  )
}

export function ActivityDecisions({
  entries,
  onOpen
}: {
  entries: readonly AgentEntry[]
  onOpen: OpenThread
}): React.JSX.Element | null {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const now = useNow(30_000)
  const rows = entries.flatMap(({ thread, todo, bot }) => {
    if (
      !todo ||
      bot ||
      thread.migrationUnsupportedPtyId !== undefined ||
      thread.currentAgentState !== 'waiting' ||
      !thread.currentAgentEntry
    ) {
      return []
    }
    const decision = readActivityDecision(thread.currentAgentEntry, now)
    return decision
      ? [
          <DecisionRow
            key={JSON.stringify([thread.worktree.id, decision.version])}
            thread={thread}
            decision={decision}
            onOpen={onOpen}
          />
        ]
      : []
  })
  if (!rows.length) {
    return null
  }
  const Chevron = expanded ? ChevronDown : ChevronRight
  return (
    <section className="max-h-[50%] shrink-0 overflow-y-auto border-b scrollbar-sleek">
      <Button
        className="w-full justify-start"
        variant="ghost-inset"
        size="sm"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <Chevron />
        {t('activity.decisions.title', 'Pending decisions')} · {rows.length}
      </Button>
      <div hidden={!expanded}>
        <p className="px-3 pb-2 text-xs text-muted-foreground">
          {t(
            'activity.decisions.note',
            'Later folds a request in this view. Check the version, reply and outcome in the source conversation. Removal does not imply approval.'
          )}
        </p>
        <ul>{rows}</ul>
      </div>
    </section>
  )
}
