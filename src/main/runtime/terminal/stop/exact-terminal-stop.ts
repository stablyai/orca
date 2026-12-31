import {
  type RuntimePtyWorktreeRecord,
  teammateOfPty
} from '../records/runtime-terminal-state-records'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { WorktreeTerminalInventory } from './worktree-terminal-inventory'
import type { TerminalIntentionalStops } from './terminal-intentional-stops'
import type { ReadyGraphWorkspaces } from './worktree-terminal-stop'
import { setsEqual } from '../identity/runtime-worktree-binding-index'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { setTimeout as delay } from 'node:timers/promises'
import { PTY_CONTROLLER_LIST_TIMEOUT_MS } from '../lifecycle/pty-controller-inventory-budget'

// Overlapping inventories can invalidate post-stop checks; retry within a fresh list budget before calling confirmed exits unverifiable.
const POST_STOP_LIVENESS_RETRY_MS = PTY_CONTROLLER_LIST_TIMEOUT_MS

const POST_STOP_LIVENESS_RETRY_DELAY_MS = 100
export type ExactTerminalStopHost = {
  getPtys(): ReadonlyMap<string, RuntimePtyWorktreeRecord>
  getPtyController(): RuntimePtyController | null
  /** Throws when the agent in the terminal must not be put to sleep. */
  assertAgentSleepAdmitted(ptyId: string): void
  /** Puts the pane to sleep when its process ends only after the stop was given up. */
  commitLateSleep(worktreeId: string, ptyId: string): void
}
/** Stops one named terminal of a worktree and checks that nothing else was running or is left. */
export class ExactTerminalStop {
  constructor(
    private readonly host: ExactTerminalStopHost,
    private readonly workspaces: ReadyGraphWorkspaces,
    private readonly inventory: WorktreeTerminalInventory,
    private readonly intentionalPtyStops: TerminalIntentionalStops
  ) {}

  private get ptyController(): RuntimePtyController | null {
    return this.host.getPtyController()
  }

  async stop(
    worktreeSelector: string,
    expectedPtyIds: readonly string[],
    opts: {
      keepHistory?: boolean
      targetOnly?: boolean
      /** Asked after the last wait before the stop; false leaves the terminal running. */
      confirmStop?: () => boolean
      onLateSleep?: () => void
    } = {}
  ): Promise<{
    stopped: number
    stoppedPtyIds: string[]
    livePtyIds: string[]
    postStopVerified: boolean
    postStopFailure?: string
    remainingLivePtyIds?: string[]
  }> {
    // Why: exact stop hibernates one known pane; worktree sleep discovers its complete host-owned set separately.
    const graphEpoch = this.workspaces.captureReadyGraphEpoch()
    const worktree = await this.workspaces.resolveWorkspaceSelector(worktreeSelector)
    this.workspaces.assertStableReadyGraph(graphEpoch)
    const expected = new Set(expectedPtyIds.filter((ptyId) => ptyId.length > 0))
    if (expected.size !== 1) {
      throw new Error('terminal_exact_stop_requires_single_pty')
    }
    const resolvedWorktrees = await this.inventory.resolvedWorktrees()
    const refreshedPtyLiveness = await this.inventory.refresh(resolvedWorktrees)
    if (!refreshedPtyLiveness) {
      throw new Error('terminal_liveness_unavailable')
    }
    // A shared agent's Home keeps each person's terminals in their own list: exact within that list.
    const list = teammateOfPty(this.host.getPtys().get([...expected][0]!)) ?? 'host'
    const liveInList = (fresh: ReadonlySet<string>) =>
      this.inventory.livePtyIds(worktree.id, list, fresh)
    const livePtyIds = liveInList(refreshedPtyLiveness)
    const targetOnly = opts.targetOnly === true
    const expectedIsLive = [...expected].every((ptyId) => livePtyIds.has(ptyId))
    if (targetOnly ? !expectedIsLive : !setsEqual(livePtyIds, expected)) {
      const error = Object.assign(new Error('terminal_stop_pty_set_mismatch'), {
        livePtyIds: [...livePtyIds].sort(),
        expectedPtyIds: [...expected].sort()
      })
      throw error
    }

    if (!this.ptyController?.stopAndWait) {
      throw new Error('terminal_exact_stop_unavailable')
    }

    if (opts.keepHistory) {
      for (const ptyId of expected) {
        this.host.assertAgentSleepAdmitted(ptyId)
      }
    }
    if (opts.confirmStop?.() === false) {
      const live = [...livePtyIds].sort()
      return {
        stopped: 0,
        stoppedPtyIds: [],
        livePtyIds: live,
        postStopVerified: false,
        postStopFailure: 'terminal_exact_stop_declined',
        remainingLivePtyIds: live
      }
    }
    const stoppedPtyIds: string[] = []
    for (const ptyId of [...expected].sort()) {
      // Why: exact-stop is the sleep transaction boundary; its exit must leave the sleeping surface for wake.
      const settleStop = opts.keepHistory
        ? this.intentionalPtyStops.mark(
            ptyId,
            'reversible',
            this.host.getPtys().get(ptyId)?.incarnationId ?? null,
            () => {
              this.host.commitLateSleep(worktree.id, ptyId)
              opts.onLateSleep?.()
            }
          )
        : null
      let stopped = false
      try {
        stopped = await this.ptyController.stopAndWait(ptyId, { keepHistory: opts.keepHistory })
      } finally {
        settleStop?.(stopped)
      }
      if (!stopped) {
        throw Object.assign(new Error('terminal_exact_stop_failed'), { ptyId })
      }
      stoppedPtyIds.push(ptyId)
    }
    const postStopLiveness = await this.refreshAfterStop(resolvedWorktrees)
    if (!postStopLiveness) {
      return {
        stopped: stoppedPtyIds.length,
        stoppedPtyIds,
        livePtyIds: [...livePtyIds].sort(),
        postStopVerified: false,
        postStopFailure: 'terminal_liveness_unavailable'
      }
    }
    const remainingLivePtyIds = liveInList(postStopLiveness)
    const stoppedTargetsStillLive = [...expected].filter((ptyId) => remainingLivePtyIds.has(ptyId))
    if (targetOnly ? stoppedTargetsStillLive.length > 0 : remainingLivePtyIds.size > 0) {
      return {
        stopped: stoppedPtyIds.length,
        stoppedPtyIds,
        livePtyIds: [...livePtyIds].sort(),
        postStopVerified: false,
        postStopFailure: 'terminal_exact_stop_still_live',
        remainingLivePtyIds: [...remainingLivePtyIds].sort()
      }
    }
    return {
      stopped: stoppedPtyIds.length,
      stoppedPtyIds,
      livePtyIds: [...livePtyIds].sort(),
      postStopVerified: true,
      ...(targetOnly && remainingLivePtyIds.size > 0
        ? { remainingLivePtyIds: [...remainingLivePtyIds].sort() }
        : {})
    }
  }

  private async refreshAfterStop(
    resolvedWorktrees: ResolvedWorktree[]
  ): Promise<Set<string> | null> {
    const deadline = Date.now() + POST_STOP_LIVENESS_RETRY_MS
    for (;;) {
      const liveness = await this.inventory.refresh(resolvedWorktrees, null, deadline)
      if (liveness || Date.now() + POST_STOP_LIVENESS_RETRY_DELAY_MS >= deadline) {
        return liveness
      }
      await delay(POST_STOP_LIVENESS_RETRY_DELAY_MS)
    }
  }
}
