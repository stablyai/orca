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

export function taskPublication(run: RunDetail, taskKey: string): PublicationView | null {
  const mine = run.publications.filter((publication) => publication.taskKey === taskKey)
  return mine.length ? mine.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a)) : null
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7)
}
