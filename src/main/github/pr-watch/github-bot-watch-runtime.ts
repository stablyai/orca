import { randomUUID } from 'node:crypto'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { GitHubPRWatch } from '../../../shared/automation-github-pr-watch'
import { groupedBy } from '../../../shared/collections/grouped-by'
import { onceClaimed } from '../../../shared/automation-once'
import type { AutomationService } from '../../automations/automation-service'
import type { Store } from '../../persistence/loading-store/store'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import type { EventRunOptions } from '../../automations/automation-trigger-runs'
import { githubPRWatchEvent } from './github-bot-watch-event'
import type { WatchObservation } from './github-bot-watch-read'

const GROUPS_PER_TICK = 3
const NORMAL_INTERVAL_MS = 60_000
const ERROR_INTERVAL_MS = 5 * NORMAL_INTERVAL_MS
type ActiveWatch = Automation & { githubPRWatch: GitHubPRWatch }
type WatchStore = Pick<
  Store,
  'getBots' | 'listAutomations' | 'listAutomationRuns' | 'updateAutomation'
>

export function bindGitHubPRWatchesToAutomations(
  service: Pick<AutomationService, 'onTick' | 'runInAutomationLane' | 'stop'>,
  store: WatchStore,
  botsEnabled: () => boolean,
  runForEvent: (id: string, event: AutomationRunEvent, options: EventRunOptions) => Promise<unknown>
): void {
  const abort = new AbortController()
  const due = new Map<string, number>()
  let checking = false

  function active(automation: Automation, now: number): automation is ActiveWatch {
    return Boolean(
      automation.enabled &&
      automation.githubPRWatch &&
      automation.once?.by &&
      automation.once.by > now &&
      botsEnabled() &&
      store.getBots().some((bot) => bot.id === automation.bot?.botId && !bot.paused) &&
      !onceClaimed(store.listAutomationRuns(automation.id))
    )
  }

  function current(watch: ActiveWatch): boolean {
    const saved = store.listAutomations().find((automation) => automation.id === watch.id)
    return (
      !abort.signal.aborted &&
      !!saved &&
      active(saved, Date.now()) &&
      saved.bot?.botId === watch.bot?.botId &&
      saved.githubPRWatch.armedAt === watch.githubPRWatch.armedAt
    )
  }

  async function record(watch: ActiveWatch, next: GitHubPRWatch): Promise<void> {
    if (JSON.stringify(watch.githubPRWatch) === JSON.stringify(next)) {
      return
    }
    await service.runInAutomationLane(watch.id, async () => {
      if (current(watch)) {
        store.updateAutomation(watch.id, { githubPRWatch: next })
      }
    })
  }

  async function check(): Promise<void> {
    const now = Date.now()
    const rows = store.listAutomations().filter((automation) => active(automation, now))
    const groups = groupedBy(rows, ({ githubPRWatch: watch }) =>
      JSON.stringify([
        watch.account,
        watch.environmentAuth ?? false,
        watch.subject.toLowerCase(),
        watch.repositoryId,
        watch.pullRequestId
      ])
    )
    for (const key of due.keys()) {
      if (!groups.has(key)) {
        due.delete(key)
      }
    }
    const queued = [...groups]
      .filter(([key]) => (due.get(key) ?? 0) <= now)
      .sort(([left], [right]) => (due.get(left) ?? 0) - (due.get(right) ?? 0))
    for (const [key, watches] of queued.slice(0, GROUPS_PER_TICK)) {
      if (abort.signal.aborted) {
        return
      }
      const first = watches.reduce((oldest, row) =>
        row.githubPRWatch.armedAt < oldest.githubPRWatch.armedAt ? row : oldest
      )
      let observation: WatchObservation
      try {
        const { observeGitHubPRWatch } = await import('./github-bot-watch-read')
        observation = await observeGitHubPRWatch(
          first.githubPRWatch,
          AbortSignal.any([abort.signal, AbortSignal.timeout(30_000)])
        )
        due.set(key, now + NORMAL_INTERVAL_MS)
      } catch {
        due.set(key, Date.now() + ERROR_INTERVAL_MS)
        for (const row of watches) {
          await record(row, {
            ...row.githubPRWatch,
            problem:
              'Last GitHub read failed; retrying. Check the saved gh account, PR access and API limits on the bot host.'
          })
        }
        continue
      }
      for (const row of watches) {
        if (!current(row)) {
          continue
        }
        const watch = row.githubPRWatch
        const skipped = new Set(
          store
            .listAutomationRuns(row.id)
            .flatMap((run) =>
              run.trigger === 'event' && run.status.startsWith('skipped_') && run.event
                ? [run.event.key]
                : []
            )
        )
        const event = githubPRWatchEvent(row, watch, observation, Date.now(), skipped)
        if (event) {
          await runForEvent(row.id, event, {
            reserve: async () =>
              current(row) ? { event, runId: randomUUID() } : { refused: true },
            created: () => undefined
          })
        } else {
          const { problem: _problem, ...saved } = watch
          await record(row, {
            ...saved,
            ...(observation.problem ? { problem: observation.problem } : {}),
            baseline: {
              ...observation.snapshot,
              ci: observation.problem ? watch.baseline.ci : observation.snapshot.ci,
              conflict:
                observation.snapshot.conflict ??
                (observation.snapshot.head === watch.baseline.head ? watch.baseline.conflict : null)
            }
          })
        }
      }
    }
  }

  const otherTick = service.onTick
  service.onTick = () => {
    otherTick?.()
    if (!checking && !abort.signal.aborted) {
      checking = true
      void check()
        .catch((error: unknown) => {
          console.warn('[github-pr-watch] Could not reconcile saved waits:', error)
        })
        .finally(() => {
          checking = false
        })
    }
  }
  const stop = service.stop.bind(service)
  service.stop = () => {
    abort.abort()
    stop()
  }
}
