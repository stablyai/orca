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
    if (
      !this.options.isGenerationCurrent(entry.provider, entry.generation) ||
      entry.terminal.hostAccount() !== entry.targetAccount
    ) {
      this.prune(paneKey)
      return { status: 'skipped', reason: 'superseded' }
    }
    const current = entry.terminal.paneForKey?.(paneKey) ?? null
    if (
      !current ||
      current.pty.ptyId !== entry.ptyId ||
      (current.pty.incarnationId ?? null) !== entry.incarnationId ||
      current.session?.id !== entry.sessionId
    ) {
      this.prune(paneKey)
      return { status: 'skipped', reason: 'superseded' }
    }
    // Check cheap synchronous gates before acquiring in-flight state or scanning holders.
    const classification = classifyPaneForAccountMove(
      current,
      entry.terminal,
      entry.targetAccount,
      this.deps,
      false
    )
    if (classification.kind === 'deferred') {
      return { status: 'deferred', reason: classification.reason }
    }
    if (classification.kind === 'blocked') {
      this.prune(paneKey)
      const outcome: SinglePaneMoveOutcome = { status: 'blocked', reason: classification.reason }
      this.options.onSettled?.(entry, outcome)
      return outcome
    }
    if (classification.kind === 'skipped') {
      this.prune(paneKey)
      return { status: 'skipped', reason: classification.reason }
    }
    this.inFlightPaneKeys.add(paneKey)
    try {
      if (this.options.holders) {
        const timeoutMs = this.deps.preStopTimeoutMs ?? SINGLE_PANE_PRE_STOP_TIMEOUT_MS
        const sharedResult = await withTimeoutResult(
          this.options.holders.isShared(
            entry.provider,
            entry.terminal,
            current,
            entry.targetAccount
          ),
          timeoutMs
        )
        if (
          this.pendingByPaneKey.get(paneKey) !== entry ||
          !this.options.isGenerationCurrent(entry.provider, entry.generation) ||
          entry.terminal.hostAccount() !== entry.targetAccount
        ) {
          if (this.pendingByPaneKey.get(paneKey) === entry) {
            this.prune(paneKey)
          }
          return { status: 'skipped', reason: 'superseded' }
        }
        if (!sharedResult.ok) {
          return { status: 'deferred', reason: 'busy' }
        }
        if (sharedResult.value) {
          this.prune(paneKey)
          const outcome: SinglePaneMoveOutcome = {
            status: 'blocked',
            reason: 'shared_conversation'
          }
          this.options.onSettled?.(entry, outcome)
          return outcome
        }
      }
      const outcome = await moveSingleAgentPane(this.deps, {
        provider: entry.provider,
        terminal: entry.terminal,
        pane: current,
        targetAccount: entry.targetAccount,
        continueAfterLimit: entry.continueAfterLimit,
        holders: this.options.holders,
        stillAllowed: () =>
          this.pendingByPaneKey.get(paneKey) === entry &&
          this.options.isGenerationCurrent(entry.provider, entry.generation) &&
          entry.terminal.hostAccount() === entry.targetAccount
      })
      if (outcome.status !== 'deferred') {
        if (this.pendingByPaneKey.get(paneKey) === entry) {
          this.prune(paneKey)
        }
        this.options.onSettled?.(entry, outcome)
      }
      return outcome
    } finally {
      this.inFlightPaneKeys.delete(paneKey)
    }
  }
}
