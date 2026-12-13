// What a run view can ask for. Which actions show is the server's `me.capabilities`, never ours.
import type {
  PublicationView,
  RunDetail,
  TaskView,
  WorkspaceView
} from '../../../../shared/cloud-bots/cloud-bots-run-wire'

export type CloudBotRunActions = {
  stop?: () => void
  retry?: (task: TaskView) => void
  /** Continue the run's published task with instructions; resolves true once the server took them. */
  followUp?: (task: TaskView, instructions: string) => Promise<boolean>
  inspect?: (task: TaskView, sha: string) => void
  reviewDiff?: (task: TaskView) => void
  publish?: (task: TaskView) => void
  /** Ask the broker to merge once GitHub's rules pass (`merge`). */
  merge?: (task: TaskView, when: 'checks_pass' | 'now') => void
  reverifyMerge?: (task: TaskView) => void
  cancelMerge?: (task: TaskView) => void
  takeover?: (task: TaskView) => void
  handback?: (workspace: WorkspaceView) => void
  openWorkspace?: (workspace: WorkspaceView) => void
  continueInOwnWorkspace?: (workspace: WorkspaceView) => void
  /** Keys (`stop`, `retry:<task>`, …) of actions in flight: their buttons stay disabled. */
  pending?: ReadonlySet<string>
}

export type CloudBotCapabilities = {
  operate: boolean
  inspect: boolean
  approve: boolean
  merge: boolean
}

export function runCapabilities(run: Pick<RunDetail, 'me'>): CloudBotCapabilities {
  const has = new Set(run.me.capabilities)
  return {
    operate: has.has('operate'),
    inspect: has.has('inspect'),
    approve: has.has('approve'),
    merge: has.has('merge')
  }
}

const TERMINAL = new Set(['finished', 'failed', 'stopped', 'delivery_failed'])

export function isTerminalPhase(phase: RunDetail['phase']): boolean {
  return TERMINAL.has(phase)
}

export function taskWorkspace(run: RunDetail, taskKey: string): WorkspaceView | null {
  return run.workspaces.find((workspace) => workspace.taskKey === taskKey) ?? null
}

/** A multi-repo bot's PR in a repo other than the task's own: its prKey ends `~r<repoId>`. */
function isOtherRepoPublication(publication: PublicationView): boolean {
  return /~r\d+$/.test(publication.prKey)
}

export function taskPublication(
  run: Pick<RunDetail, 'publications'>,
  taskKey: string
): PublicationView | null {
  const mine = run.publications.filter(
    (publication) => publication.taskKey === taskKey && !isOtherRepoPublication(publication)
  )
  return mine.length ? mine.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a)) : null
}

/** A multi-repo task's PRs in its other repos: the newest publication of each, in repo order. */
export function taskRepoPublications(
  run: Pick<RunDetail, 'publications'>,
  taskKey: string
): PublicationView[] {
  const newest = new Map<string, PublicationView>()
  for (const publication of run.publications) {
    if (publication.taskKey !== taskKey || !isOtherRepoPublication(publication)) {
      continue
    }
    const seen = newest.get(publication.prKey)
    if (!seen || publication.updatedAt > seen.updatedAt) {
      newest.set(publication.prKey, publication)
    }
  }
  return [...newest.values()].sort((a, b) =>
    (a.repoFullName ?? '').localeCompare(b.repoFullName ?? '')
  )
}

const OPEN_PR_STATES = new Set(['created', 'updated', 'existing'])

/**
 * The task follow-up instructions go to: the one behind the run's most recently updated open PR.
 * The connector picks it the same way and refuses any other with `not_published_task`.
 */
export function publishedTaskKey(run: Pick<RunDetail, 'publications'>): string | null {
  const open = run.publications.filter(
    (publication) => publication.prNumber != null && OPEN_PR_STATES.has(publication.state)
  )
  return open.length ? open.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a)).taskKey : null
}

/** Follow-ups need the task settled: still running, it already takes the newest instructions. */
const FOLLOW_UP_STATES = new Set(['failed', 'blocked', 'succeeded'])

export function canFollowUpTask(run: RunDetail, task: TaskView): boolean {
  return (
    !isTerminalPhase(run.phase) &&
    run.me.capabilities.includes('operate') &&
    FOLLOW_UP_STATES.has(task.state) &&
    publishedTaskKey(run) === task.taskKey
  )
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7)
}
