import { MAX_PANE_KEY_LEN } from '#shared/agent-hook-listener/listener-limits'
import { normalizeAgentWaitReason } from '#shared/agent-status/wait-reason/agent-wait-reason'
import {
  shouldClearWaitReasonOnTransition,
  type StoredAgentWaitReason
} from '#shared/agent-status/wait-reason/agent-wait-reason-lifecycle'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'

// Bound retained wait reasons across long sessions; evict least recently updated first.
const MAX_WAIT_REASONS = 1024

export type PaneWaitReasonUpdateResult = {
  changed: boolean
  waitReason: string | null
}

/** Ephemeral per-pane external wait reasons stitched onto terminal status rows at publication. */
export class PaneWaitReasons {
  private readonly byPaneKey = new Map<string, StoredAgentWaitReason>()

  constructor(
    private readonly aliases: Pick<PaneKeyAliases, 'resolve'>,
    private readonly rows: Pick<HookStatusRows, 'get'>,
    private readonly republish: (paneKey: string) => void
  ) {}

  set(rawPaneKey: string, reason: string | null, now = Date.now()): PaneWaitReasonUpdateResult {
    const paneKey = this.aliases.resolve(rawPaneKey.trim())
    if (!paneKey || paneKey.length > MAX_PANE_KEY_LEN) {
      return { changed: false, waitReason: null }
    }
    if (reason === null) {
      const deleted = this.byPaneKey.delete(paneKey)
      if (deleted) {
        this.republish(paneKey)
      }
      return { changed: deleted, waitReason: null }
    }
    const normalized = normalizeAgentWaitReason(reason)
    if (!normalized) {
      return { changed: false, waitReason: this.byPaneKey.get(paneKey)?.reason ?? null }
    }
    const previous = this.byPaneKey.get(paneKey)
    const row = this.rows.get(paneKey)
    const next: StoredAgentWaitReason = {
      reason: normalized,
      setAt: now,
      setInState: row?.payload.state ?? null,
      ...(row?.turnStartedAt !== undefined ? { turnStartedAt: row.turnStartedAt } : {}),
      ...(row?.personSentAt !== undefined ? { personSentAt: row.personSentAt } : {}),
      ...(row?.turnEndedAt !== undefined ? { turnEndedAt: row.turnEndedAt } : {}),
      ...(row?.toolUseId !== undefined ? { originToolUseId: row.toolUseId } : {}),
      ...(row?.payload.toolName !== undefined ? { originToolName: row.payload.toolName } : {}),
      ...(row?.payload.toolInput !== undefined ? { originToolInput: row.payload.toolInput } : {})
    }
    this.byPaneKey.delete(paneKey)
    this.byPaneKey.set(paneKey, next)
    if (this.byPaneKey.size > MAX_WAIT_REASONS) {
      const oldest = this.byPaneKey.keys().next().value
      if (oldest !== undefined) {
        this.byPaneKey.delete(oldest)
      }
    }
    const changed = previous?.reason !== normalized
    if (changed) {
      this.republish(paneKey)
    }
    return { changed, waitReason: normalized }
  }

  get(rawPaneKey: string): string | undefined {
    return this.byPaneKey.get(this.aliases.resolve(rawPaneKey))?.reason
  }

  /** Reconcile an active wait reason against an incoming status row; returns true if cleared. */
  onRowTransition(
    rawPaneKey: string,
    _previous: EnrichedAgentHookEventPayload | undefined,
    next: EnrichedAgentHookEventPayload,
    context: {
      hookEventName?: string
      isReplay?: boolean
      sessionCleared?: boolean
    }
  ): boolean {
    const paneKey = this.aliases.resolve(rawPaneKey)
    const stored = this.byPaneKey.get(paneKey)
    if (!stored) {
      return false
    }
    const clear = shouldClearWaitReasonOnTransition(stored, {
      nextState: next.payload.state,
      workingMode: next.payload.workingMode,
      hookEventName: context.hookEventName ?? next.hookEventName,
      isReplay: context.isReplay ?? next.isReplay,
      sessionCleared: context.sessionCleared ?? next.sessionCleared,
      sessionBoundary: next.payload.sessionBoundary,
      turnStartedAt: next.turnStartedAt,
      personSentAt: next.personSentAt,
      turnEndedAt: next.turnEndedAt,
      toolUseId: next.toolUseId,
      toolName: next.payload.toolName,
      toolInput: next.payload.toolInput
    })
    if (!clear) {
      return false
    }
    this.byPaneKey.delete(paneKey)
    return true
  }

  forget(rawPaneKey: string): boolean {
    const paneKey = this.aliases.resolve(rawPaneKey)
    const deletedResolved = this.byPaneKey.delete(paneKey)
    const deletedRaw = paneKey !== rawPaneKey ? this.byPaneKey.delete(rawPaneKey) : false
    return deletedResolved || deletedRaw
  }

  move(fromPaneKey: string, toPaneKey: string): void {
    const stored = this.byPaneKey.get(fromPaneKey)
    if (!stored) {
      return
    }
    this.byPaneKey.delete(fromPaneKey)
    this.byPaneKey.set(toPaneKey, stored)
  }

  clear(): void {
    this.byPaneKey.clear()
  }

  /** Stitch without mutating the stored row. */
  stitch<T extends Pick<EnrichedAgentHookEventPayload, 'paneKey' | 'waitReason'>>(row: T): T {
    const waitReason = this.byPaneKey.get(this.aliases.resolve(row.paneKey))?.reason
    if (waitReason === row.waitReason) {
      return row
    }
    if (waitReason === undefined) {
      const copy = { ...row }
      delete copy.waitReason
      return copy
    }
    return { ...row, waitReason }
  }
}
