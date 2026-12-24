import { isDeepStrictEqual } from 'node:util'
import type {
  AgentListPublication,
  AgentListVerdictUpdate
} from '../../../shared/agent-status/presentation/agent-list-status'
import type { ActivityMarkPatch } from '../../../shared/agent-status/activity-marks/activity-mark-patch'
import { notifyRuntimeListeners } from '../events/runtime-listener-delivery'

/** A read, manual-unread turn, or clear this host applied to a pane's marks without the window. */
export type AgentListFallbackMarks = { read?: number; unread?: number; cleared?: number }

/** Changed pane keys; null when any pane may have changed. */
export type AgentListChangeListener = (paneKeys: ReadonlySet<string> | null) => void

/** Main's copy of the window's Agents-list verdicts, kept from its resets and changes. */
export class AgentListVerdictMirror {
  private publication: AgentListPublication | null = null
  // A reloading window's list is hidden, not dropped, so a cancelled reload keeps what it sent.
  private withheld = false
  private readonly listeners = new Set<AgentListChangeListener>()
  // Newer than the window's verdicts for their panes until it publishes those panes again.
  private readonly fallbacks = new Map<string, AgentListFallbackMarks>()

  constructor(private readonly onChanged: (paneKeys: ReadonlySet<string> | null) => void) {}

  read(): AgentListPublication | null {
    return this.withheld ? null : this.publication
  }

  /** True whenever a desktop window still owns a publication, even while temporarily withheld during reload. */
  hasPublication(): boolean {
    return this.publication !== null
  }

  readFallbacks(): ReadonlyMap<string, AgentListFallbackMarks> {
    return this.fallbacks
  }

  /** Keeps a read, unread or clear the host's marks took while the window didn't answer; listed clients hear of it. */
  noteFallback(patch: ActivityMarkPatch): void {
    // Only panes the window listed: a host with no window keeps none, and republishing or removing a pane drops it.
    const verdicts = this.publication?.verdicts
    if (!verdicts) {
      return
    }
    const paneKeys = new Set<string>()
    const note = (paneKey: string, field: keyof AgentListFallbackMarks, at: number | null) => {
      if (!Object.hasOwn(verdicts, paneKey)) {
        return
      }
      const marks = this.fallbacks.get(paneKey) ?? {}
      if (at === null) {
        if (field === 'cleared' || marks[field] === undefined) {
          return
        }
        const next = { ...marks }
        delete next[field]
        if (Object.keys(next).length === 0) {
          this.fallbacks.delete(paneKey)
        } else {
          this.fallbacks.set(paneKey, next)
        }
        paneKeys.add(paneKey)
        return
      }
      const clearsUnread = field === 'read' && marks.unread !== undefined && marks.unread <= at
      if (at <= (marks[field] ?? 0) && !clearsUnread) {
        return
      }
      const next: AgentListFallbackMarks = { ...marks, [field]: Math.max(marks[field] ?? 0, at) }
      if (clearsUnread) {
        delete next.unread
      }
      this.fallbacks.set(paneKey, next)
      paneKeys.add(paneKey)
    }
    for (const [paneKey, at] of Object.entries(patch.acknowledgedAgentsByPaneKey ?? {})) {
      note(paneKey, 'read', at)
    }
    for (const [paneKey, turn] of Object.entries(patch.manuallyUnreadTurnsByPaneKey ?? {})) {
      note(paneKey, 'unread', turn)
    }
    for (const [paneKey, at] of Object.entries(patch.activityClearedAtByPaneKey ?? {})) {
      note(paneKey, 'cleared', at)
    }
    if (paneKeys.size > 0 && this.read()) {
      this.emit(paneKeys)
    }
  }

  subscribe(listener: AgentListChangeListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** The whole list, or null with no window to publish it. */
  set(next: AgentListPublication | null): void {
    const previous = this.read()
    const hadPublication = this.publication !== null
    const wasWithheld = this.withheld
    const fallbackKeys = [...this.fallbacks.keys()]
    this.fallbacks.clear()
    this.publication = next
    this.withheld = false
    if (previous && next) {
      const paneKeys = new Set<string>(fallbackKeys)
      for (const paneKey of Object.keys(previous.verdicts)) {
        if (!isDeepStrictEqual(previous.verdicts[paneKey], next.verdicts[paneKey])) {
          paneKeys.add(paneKey)
        }
      }
      for (const paneKey of Object.keys(next.verdicts)) {
        if (!Object.hasOwn(previous.verdicts, paneKey)) {
          paneKeys.add(paneKey)
        }
      }
      if (paneKeys.size > 0) {
        this.emit(paneKeys)
      }
      return
    }
    // Dropping fallbacks or ending a withheld reload into headless mode changes what readers see.
    const changed =
      fallbackKeys.length > 0 ||
      (wasWithheld && hadPublication && next === null) ||
      !isDeepStrictEqual(previous?.verdicts, next?.verdicts)
    if (changed) {
      this.emit(null)
    }
  }

  apply(update: AgentListVerdictUpdate | null): void {
    if (update?.kind !== 'changes') {
      this.set(update?.publication ?? null)
      return
    }
    // Every document resets first; changes without a base have nothing to apply to.
    if (!this.publication) {
      return
    }
    // Owned: the publication came over IPC, and readers look verdicts up on each read.
    const { verdicts } = this.publication
    const paneKeys = new Set<string>()
    for (const [paneKey, verdict] of Object.entries(update.changed)) {
      verdicts[paneKey] = verdict
      paneKeys.add(paneKey)
      this.fallbacks.delete(paneKey)
    }
    for (const paneKey of update.removed) {
      delete verdicts[paneKey]
      paneKeys.add(paneKey)
      this.fallbacks.delete(paneKey)
    }
    this.publication.publishedAt = update.publishedAt
    if (paneKeys.size > 0 && !this.withheld) {
      this.emit(paneKeys)
    }
  }

  /** Notifies list readers when the host's own marks move while no desktop window owns a publication. */
  noteMarksChanged(paneKeys: ReadonlySet<string> | null = null): void {
    if (!this.hasPublication()) {
      this.emit(paneKeys)
    }
  }

  withhold(): void {
    const visible = this.read()
    this.withheld = true
    if (visible) {
      this.emit(null)
    }
  }

  /** A cancelled reload shows the surviving document's list again. */
  restore(): void {
    if (this.withheld) {
      this.withheld = false
      if (this.publication) {
        this.emit(null)
      }
    }
  }

  private emit(paneKeys: ReadonlySet<string> | null): void {
    notifyRuntimeListeners(
      [this.onChanged],
      (notify) => notify(paneKeys),
      'agent list client event'
    )
    notifyRuntimeListeners(this.listeners, (listener) => listener(paneKeys), 'agent list')
  }
}
