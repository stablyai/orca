import type { Automation } from '../../../shared/automations/automation-definition'
import type { GitHubPRWatch } from '../../../shared/automation-github-pr-watch'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import type { WatchObservation } from './github-bot-watch-read'

export function githubPRWatchEvent(
  automation: Pick<Automation, 'on' | 'createdAt' | 'missedRunGraceMinutes'>,
  watch: GitHubPRWatch,
  observation: WatchObservation,
  now: number
): AutomationRunEvent | null {
  const { baseline, subject, pullRequestId } = watch
  const { snapshot, conclusion } = observation
  const seen = new Set(baseline.recent)
  const since = Math.max(
    Math.floor(watch.armedAt / 1000) * 1000,
    now - automation.missedRunGraceMinutes * 60_000
  )
  const discussion = observation.discussion
    .filter((item) => item.at >= since && !seen.has(item.key))
    .sort((left, right) => left.at - right.at || left.key.localeCompare(right.key))[0]
  const change =
    snapshot.state !== 'OPEN' && snapshot.state !== baseline.state
      ? { kind: snapshot.state === 'MERGED' ? 'pr_merged' : 'pr_closed', key: snapshot.state }
      : snapshot.state === 'OPEN' &&
          snapshot.conflict &&
          (!baseline.conflict || snapshot.head !== baseline.head)
        ? { kind: 'pr_conflicted', key: `conflict:${snapshot.head}` }
        : discussion
          ? discussion
          : conclusion && baseline.ci && snapshot.ci !== baseline.ci
            ? {
                kind: 'ci_finished',
                key: snapshot.ci,
                text: `Current head ${snapshot.head}: CI ${conclusion}.`
              }
            : null
  const trigger = automation.on?.find(
    (rule) => rule.source === 'github' && rule.event === change?.kind
  )
  if (!change || !trigger) {
    return null
  }
  return {
    key: `host-pr:${pullRequestId}:${change.key}`,
    triggerId: trigger.id,
    source: 'github',
    event: trigger.event,
    subject,
    place: subject,
    url: `https://github.com/${subject.replace('#', '/pull/')}`,
    occurredAt: 'at' in change ? Math.max(automation.createdAt, change.at) : now,
    ...('actor' in change ? { actor: change.actor } : {}),
    ...('text' in change ? { text: change.text } : {})
  }
}
