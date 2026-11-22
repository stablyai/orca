// A run's artifacts (transcripts, review diffs, test logs, summaries) and how long each is kept.
// An expired or deleted one says when it went, in place of anything to open.
import React from 'react'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import type { RunDetail } from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import { formatCloudBotDate } from './cloud-bot-run-workspace-copy'

type Artifact = NonNullable<RunDetail['artifacts']>[number]

function kindLabel(kind: Artifact['kind'], t: Translate): string {
  switch (kind) {
    case 'transcript':
      return t('cloudBots.artifacts.transcript', 'Transcript')
    case 'review_diff':
      return t('cloudBots.artifacts.reviewDiff', 'Review diff')
    case 'test_log':
      return t('cloudBots.artifacts.testLog', 'Test log')
    case 'summary':
      return t('cloudBots.artifacts.summary', 'Summary')
    case 'unknown':
      return t('cloudBots.artifacts.other', 'Artifact')
  }
}

export function CloudBotRunArtifacts({ run }: { run: RunDetail }): React.JSX.Element | null {
  const t = useTranslate()
  const locale = useIntlLocale()
  const artifacts = run.artifacts ?? []
  if (artifacts.length === 0) {
    return null
  }
  return (
    <section className="space-y-1">
      <h4 className="text-xs font-medium text-muted-foreground">
        {t('cloudBots.artifacts.title', 'Artifacts')}
      </h4>
      <ul className="space-y-0.5">
        {artifacts.map((artifact) => {
          const date = formatCloudBotDate(artifact.retainUntil, locale)
          const deleted = artifact.state === 'deleted'
          const expired = artifact.state === 'expired'
          return (
            <li key={artifact.artifactId} className="flex items-baseline gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate">{kindLabel(artifact.kind, t)}</span>
              <span className="shrink-0 text-muted-foreground">
                {deleted
                  ? t('cloudBots.artifacts.deleted', 'Deleted')
                  : expired
                    ? t('cloudBots.artifacts.expired', 'Expired on {{date}}', { date })
                    : t('cloudBots.artifacts.keptUntil', 'Kept until {{date}}', { date })}
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
