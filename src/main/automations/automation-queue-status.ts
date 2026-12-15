import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import {
  AUTOMATION_QUEUE_FINISHED_WINDOW_MS,
  type AutomationQueueFlow,
  type AutomationQueueFlowStep,
  type AutomationQueueItem,
  type AutomationQueueStatus,
  type AutomationQueueTakenItem
} from '../../shared/automations/queue/automation-queue-types'
import type { HarnessRun } from '../../shared/harness/harness-run-types'
import type { Repo } from '../../shared/repository/repo-types'
import {
  getRepoIdFromWorktreeId,
  splitWorktreeId,
  worktreeIdentityKey
} from '../../shared/worktree/id'
import type { WorktreeLineage } from '../../shared/worktree/lineage-types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import {
  countAutomationActiveWork,
  createAutomationWorkScope,
  isActiveAutomationRun,
  isLiveHarnessRun
} from './automation-active-work'

const MAX_FINISHED = 20
const ACTIVITY_LINES = 3
const MAX_ACTIVITY_LINE = 240

export type AutomationQueueStatusInput = {
  automation: Automation
  runs: readonly AutomationRun[]
  worktreeMeta: Readonly<Record<string, WorktreeMeta>>
  lineage: Readonly<Record<string, WorktreeLineage>>
  harnessRuns: readonly HarnessRun[]
  repos: readonly Pick<Repo, 'id' | 'displayName'>[]
  items: readonly AutomationQueueItem[]
  taken: readonly AutomationQueueTakenItem[]
  now: number
}

/** Each work node of the flow once, in graph order, with how far the run got through it. */
export function harnessRunQueueSteps(run: HarnessRun): AutomationQueueFlowStep[] {
  return run.flow.nodes
    .filter((node) => node.kind !== 'start' && node.kind !== 'end')
    .map((node) => {
      const visits = run.steps.filter((step) => step.nodeId === node.id)
      const live = visits.some((step) => step.status === 'running' || step.status === 'waiting')
      const done = visits.some((step) => step.status === 'done')
      return {
        nodeId: node.id,
        title: node.title,
        state: live ? 'current' : done ? 'done' : 'todo',
        startedAt: visits[0]?.startedAt ?? null,
        endedAt: live ? null : (visits.at(-1)?.endedAt ?? null)
      }
    })
}

function harnessRunLabel(run: HarnessRun): string | null {
  const start = run.flow.nodes.find((node) => node.kind === 'start')
  const field = start?.kind === 'start' ? start.fields[0] : undefined
  const value = field ? run.vars[field.key]?.trim() : undefined
  return value || null
}

function latestActivity(run: HarnessRun): string[] {
  const step = run.steps.findLast((entry) => entry.output.trim())
  return (step?.output ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-ACTIVITY_LINES)
    .map((line) => line.slice(0, MAX_ACTIVITY_LINE))
}

export function buildAutomationQueueStatus(
  input: AutomationQueueStatusInput
): AutomationQueueStatus {
  const { automation } = input
  const scope = {
    automationId: automation.id,
    runs: input.runs,
    worktreeMeta: input.worktreeMeta,
    lineage: input.lineage
  }
  const rootOf = createAutomationWorkScope(scope)
  const metaByKey = new Map(
    Object.entries(input.worktreeMeta).map(([id, meta]) => [worktreeIdentityKey(id), meta])
  )
  const repoName = (worktreeId: string): string | null =>
    input.repos.find((repo) => repo.id === getRepoIdFromWorktreeId(worktreeId))?.displayName ?? null
  const takenByLabel = new Map(input.taken.map((item) => [item.label, item]))

  const flowOf = (run: HarnessRun): AutomationQueueFlow => {
    const label = harnessRunLabel(run)
    const taken = label ? takenByLabel.get(label) : undefined
    const current = run.steps.findLast(
      (step) => step.status === 'running' || step.status === 'waiting'
    )
    return {
      id: run.id,
      kind: 'harness',
      status: run.status,
      label: label ?? run.flowName,
      title: taken?.title ?? run.flowName,
      flowName: run.flowName,
      worktreeId: run.worktreeId,
      workspacePath: splitWorktreeId(run.worktreeId)?.worktreePath ?? null,
      workspaceName: metaByKey.get(worktreeIdentityKey(run.worktreeId))?.displayName ?? null,
      repoName: taken?.repo ?? repoName(run.worktreeId),
      startedAt: run.createdAt,
      endedAt: isLiveHarnessRun(run) ? null : run.updatedAt,
      steps: harnessRunQueueSteps(run),
      agent: current?.agent ?? null,
      activity: latestActivity(run),
      error: run.error
    }
  }

  const scoped = input.harnessRuns.filter((run) => rootOf(run.worktreeId) !== null)
  const live = scoped.filter(isLiveHarnessRun)
  const flowRoots = new Set(live.map((run) => rootOf(run.worktreeId)))
  const runCards: AutomationQueueFlow[] = input.runs
    .filter(
      (run) =>
        run.automationId === automation.id &&
        isActiveAutomationRun(run) &&
        !(run.workspaceId && flowRoots.has(worktreeIdentityKey(run.workspaceId)))
    )
    .map((run) => ({
      id: run.id,
      kind: 'automation-run',
      status: 'running',
      label: run.runNumber ? `#${run.runNumber}` : run.title,
      title: run.title,
      flowName: automation.name,
      worktreeId: run.workspaceId,
      workspacePath: run.workspaceId
        ? (splitWorktreeId(run.workspaceId)?.worktreePath ?? null)
        : null,
      workspaceName: run.workspaceDisplayName ?? null,
      repoName: run.workspaceId ? repoName(run.workspaceId) : null,
      startedAt: run.dispatchedAt ?? run.startedAt ?? run.createdAt,
      endedAt: null,
      steps: [],
      agent: automation.agentId,
      activity: [],
      error: run.error
    }))
  const since = input.now - AUTOMATION_QUEUE_FINISHED_WINDOW_MS
  return {
    automationId: automation.id,
    maxParallelRuns: automation.maxParallelRuns ?? null,
    nextRunAt: automation.nextRunAt,
    activeCount: countAutomationActiveWork({ ...scope, harnessRuns: input.harnessRuns }),
    running: [...live.map(flowOf), ...runCards].sort((a, b) => a.startedAt - b.startedAt),
    items: [...input.items],
    finished: scoped
      .filter((run) => !isLiveHarnessRun(run) && run.updatedAt >= since)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_FINISHED)
      .map(flowOf)
  }
}
