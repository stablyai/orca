import type { Automation } from '../../shared/automations/automation-definition'
import {
  automationRunFailure,
  type AutomationRunFailure
} from '../../shared/automations/history/automation-run-failure-copy'
import type {
  AutomationQueueItem,
  AutomationQueueStatus,
  AutomationQueueTakenItem
} from '../../shared/automations/queue/automation-queue-types'
import type { HarnessRun } from '../../shared/harness/harness-run-types'
import type { Store } from '../persistence/loading-store/store'
import { countAutomationActiveWork } from './automation-active-work'
import { buildAutomationQueueStatus } from './automation-queue-status'
import type { AutomationRunWriter } from './run-history/run-writer'

type WorkStore = Pick<
  Store,
  | 'listAutomations'
  | 'listAutomationRuns'
  | 'getAllWorktreeMeta'
  | 'getAllWorktreeLineage'
  | 'getRepos'
>

export class AutomationWorkTracker {
  constructor(
    private readonly store: WorkStore,
    private readonly harnessRuns: () => Promise<readonly HarnessRun[]>
  ) {}

  async countActiveWork(automationId: string): Promise<number> {
    return countAutomationActiveWork({
      automationId,
      runs: this.store.listAutomationRuns(automationId),
      worktreeMeta: this.store.getAllWorktreeMeta(),
      lineage: this.store.getAllWorktreeLineage(),
      harnessRuns: await this.harnessRuns()
    })
  }

  async isAtCapacity(automation: Automation): Promise<boolean> {
    const max = automation.maxParallelRuns
    return max !== undefined && (await this.countActiveWork(automation.id)) >= max
  }

  /**
   * Whether this tick ends without a launch: WSL now owns the schedule (no row churn), a refusal
   * folded into the previous skip, or the automation is at its parallel limit.
   */
  async skipScheduledTick(
    runs: AutomationRunWriter,
    automation: Automation,
    scheduledFor: number,
    refusal: AutomationRunFailure | null
  ): Promise<boolean> {
    if (refusal) {
      return (
        refusal.errorCode === 'wslMoveOwnedByHost' ||
        (await runs.repeatSkip(automation.id, refusal.error, scheduledFor)) !== null
      )
    }
    if (!(await this.isAtCapacity(automation))) {
      return false
    }
    // Fold consecutive capacity skips into one row so a long flow does not flood run history.
    const failure = automationRunFailure('atCapacity')
    if (!(await runs.repeatSkip(automation.id, failure.error, scheduledFor))) {
      const run = await runs.createRun(automation, scheduledFor)
      await runs.updateRun({
        runId: run.id,
        status: 'skipped_unavailable',
        workspaceId: automation.workspaceId,
        ...failure
      })
    }
    return true
  }

  async describeQueue(
    automationId: string,
    queue: { items: readonly AutomationQueueItem[]; taken: readonly AutomationQueueTakenItem[] }
  ): Promise<AutomationQueueStatus> {
    const automation = this.store.listAutomations().find((entry) => entry.id === automationId)
    if (!automation) {
      throw new Error('Automation not found.')
    }
    return buildAutomationQueueStatus({
      automation,
      runs: this.store.listAutomationRuns(automationId),
      worktreeMeta: this.store.getAllWorktreeMeta(),
      lineage: this.store.getAllWorktreeLineage(),
      harnessRuns: await this.harnessRuns(),
      repos: this.store.getRepos(),
      items: queue.items,
      taken: queue.taken,
      now: Date.now()
    })
  }

  /** The Harness run behind `flowId` when it belongs to this automation's workspaces. */
  async findFlow(automationId: string, flowId: string): Promise<HarnessRun | null> {
    const status = await this.describeQueue(automationId, { items: [], taken: [] })
    const inScope = [...status.running, ...status.finished].some(
      (flow) => flow.kind === 'harness' && flow.id === flowId
    )
    return inScope ? ((await this.harnessRuns()).find((run) => run.id === flowId) ?? null) : null
  }
}
