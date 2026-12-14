import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter
} from '../../../providers/accounts/automatic-switch-adapter'
import type { AutomaticPaneHolderStore } from './automatic-pane-holders'
import {
  classifyPaneForAccountMove,
  moveSingleAgentPane,
  SINGLE_PANE_PRE_STOP_TIMEOUT_MS,
  type SinglePaneAccountMoveDeps,
  type SinglePaneMoveOutcome
} from './single-pane-account-move'

export type DeferredPaneAccountMove = {
  provider: AutomaticSwitchProvider
  paneKey: string
  ptyId: string
  incarnationId: string | null
  sessionId: string
  targetAccount: string | null
  generation: string
  continueAfterLimit: boolean
  terminal: AutomaticSwitchTerminalAdapter
}

/** O(1) per-pane deferred move registry: no reservation held while busy or draft-bearing, and one
 *  stalled pane never blocks unrelated panes at their safe idle edge. */
export class DeferredPaneAccountMoveTracker {
  private readonly pendingByPaneKey = new Map<string, DeferredPaneAccountMove>()
  private readonly paneKeyByPtyId = new Map<string, string>()
  private readonly inFlightPaneKeys = new Set<string>()

  constructor(
    private readonly deps: SinglePaneAccountMoveDeps,
    private readonly options: {
      holders?: AutomaticPaneHolderStore
      isGenerationCurrent: (provider: AutomaticSwitchProvider, generation: string) => boolean
      onSettled?: (entry: DeferredPaneAccountMove, outcome: SinglePaneMoveOutcome) => void
    }
  ) {}

  get size(): number {
    return this.pendingByPaneKey.size
  }

  has(paneKey: string): boolean {
    return this.pendingByPaneKey.has(paneKey)
  }

  defer(entry: DeferredPaneAccountMove): void {
    const previous = this.pendingByPaneKey.get(entry.paneKey)
    if (previous) {
      this.paneKeyByPtyId.delete(previous.ptyId)
    }
    this.pendingByPaneKey.set(entry.paneKey, entry)
    this.paneKeyByPtyId.set(entry.ptyId, entry.paneKey)
  }

  prune(paneKey: string): void {
    const entry = this.pendingByPaneKey.get(paneKey)
    if (entry) {
      this.pendingByPaneKey.delete(paneKey)
      this.paneKeyByPtyId.delete(entry.ptyId)
    }
  }

  notePtyExited(ptyId: string): void {
    const paneKey = this.paneKeyByPtyId.get(ptyId)
    if (paneKey !== undefined) {
      this.prune(paneKey)
    }
  }

  supersede(provider: AutomaticSwitchProvider, keepGeneration?: string): void {
    for (const [paneKey, entry] of this.pendingByPaneKey) {
      if (entry.provider === provider && entry.generation !== keepGeneration) {
        this.prune(paneKey)
      }
    }
  }

  async onPaneSafeEdge(paneKey: string): Promise<SinglePaneMoveOutcome | null> {
    const entry = this.pendingByPaneKey.get(paneKey)
    if (!entry || this.inFlightPaneKeys.has(paneKey)) {
      return null
    }
    const isCurrentEntry = () =>
      this.pendingByPaneKey.get(paneKey) === entry &&
      this.options.isGenerationCurrent(entry.provider, entry.generation) &&
      entry.terminal.hostAccount() === entry.targetAccount
    const settle = (outcome: SinglePaneMoveOutcome) => {
      if (this.pendingByPaneKey.get(paneKey) === entry) {
        this.prune(paneKey)
      }
      if (outcome.status !== 'skipped') {
        this.options.onSettled?.(entry, outcome)
      }
      return outcome
    }
    const current = isCurrentEntry() ? (entry.terminal.paneForKey?.(paneKey) ?? null) : null
    if (
      !current ||
      current.pty.ptyId !== entry.ptyId ||
      (current.pty.incarnationId ?? null) !== entry.incarnationId ||
      current.session?.id !== entry.sessionId
    ) {
      return settle({ status: 'skipped', reason: 'superseded' })
    }
    const cls = classifyPaneForAccountMove(
      current,
      entry.terminal,
      entry.targetAccount,
      this.deps,
      false
    )
    if (cls.kind === 'deferred') {
      return { status: 'deferred', reason: cls.reason }
    }
    if (cls.kind !== 'eligible') {
      return settle(
        cls.kind === 'blocked'
          ? { status: 'blocked', reason: cls.reason }
          : { status: 'skipped', reason: cls.reason }
      )
    }
    this.inFlightPaneKeys.add(paneKey)
    try {
      if (this.options.holders) {
        const shared = await withTimeoutResult(
          this.options.holders.isShared(
            entry.provider,
            entry.terminal,
            current,
            entry.targetAccount
          ),
          this.deps.preStopTimeoutMs ?? SINGLE_PANE_PRE_STOP_TIMEOUT_MS
        )
        if (!isCurrentEntry()) {
          return settle({ status: 'skipped', reason: 'superseded' })
        }
        if (!shared.ok) {
          return { status: 'deferred', reason: 'busy' }
        }
        if (shared.value) {
          return settle({ status: 'blocked', reason: 'shared_conversation' })
        }
      }
      const outcome = await moveSingleAgentPane(this.deps, {
        provider: entry.provider,
        terminal: entry.terminal,
        pane: current,
        targetAccount: entry.targetAccount,
        continueAfterLimit: entry.continueAfterLimit,
        holders: this.options.holders,
        stillAllowed: isCurrentEntry
      })
      return outcome.status === 'deferred' ? outcome : settle(outcome)
    } finally {
      this.inFlightPaneKeys.delete(paneKey)
    }
  }
}
