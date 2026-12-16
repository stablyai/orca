import { isDeepStrictEqual } from 'node:util'
import type {
  AgentListPublication,
  AgentListVerdictUpdate
} from '../../../shared/agent-status/presentation/agent-list-status'
import type { ActivityMarkPatch } from '../../../shared/agent-status/activity-marks/activity-mark-patch'
import { notifyRuntimeListeners } from '../events/runtime-listener-delivery'

/** A read or clear this host applied to a pane's marks without the window, by host-clock stamp. */
export type AgentListFallbackMarks = { read?: number; cleared?: number }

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

  constructor(private readonly onChanged: () => void) {}

  read(): AgentListPublication | null {
    return this.withheld ? null : this.publication
  }

  readFallbacks(): ReadonlyMap<string, AgentListFallbackMarks> {
    return this.fallbacks
  }

  /** Keeps a read or clear the host's marks took while the window didn't answer; listed clients hear of it. */
  noteFallback(patch: ActivityMarkPatch): void {
    // Only panes the window listed: a host with no window keeps none, and republishing or removing a pane drops it.
    const verdicts = this.publication?.verdicts
    if (!verdicts) {
      return
    }
    const paneKeys = new Set<string>()
    const note = (paneKey: string, field: keyof AgentListFallbackMarks, at: number | null) => {
      const marks = this.fallbacks.get(paneKey) ?? {}
      if (Object.hasOwn(verdicts, paneKey) && at !== null && at > (marks[field] ?? 0)) {
        this.fallbacks.set(paneKey, { ...marks, [field]: at })
        paneKeys.add(paneKey)
      }
    }
    for (const [paneKey, at] of Object.entries(patch.acknowledgedAgentsByPaneKey ?? {})) {
      note(paneKey, 'read', at)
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
    // Dropping fallbacks can change what worktree.ps shows even when the verdicts are the same.
    const changed =
      this.fallbacks.size > 0 || !isDeepStrictEqual(this.read()?.verdicts, next?.verdicts)
    this.fallbacks.clear()
    this.publication = next
    this.withheld = false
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

  noteMarksChanged(): void {
    if (!this.read()) {
      this.emit(null)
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
    notifyRuntimeListeners([this.onChanged], (notify) => notify(), 'agent list client event')
    notifyRuntimeListeners(this.listeners, (listener) => listener(paneKeys), 'agent list')
  }
}
