import {
  completedProgramExit,
  fitCompletedOutput,
  type CompletedOutputScreen,
  type CompletedProgramOutput,
  type TerminalCompletedOutput
} from '../../../../shared/terminal/pty/launch/terminal-completed-output'
import { worktreeIdentityKey } from '../../../../shared/worktree/id'
import type { TerminalExitCause } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'

export type ProgramPane = { worktreeId: string; tabId: string; leafId: string; ptyId: string }

/** What the store needs from the runtime that hosts the panes. */
export type CompletedProgramPaneHost = {
  /** Keeps the PTY's screen model through its exit until released. */
  holdModelThroughExit(ptyId: string): () => void
  /** Each exit of the PTY, including one before the create replied. */
  observeExit(
    ptyId: string,
    onExit: (
      exit: { code: number; cause: TerminalExitCause },
      incarnationId: string | null,
      output?: TerminalCompletedOutput
    ) => void
  ): () => void
  readModel(ptyId: string, scrollbackRows: number): Promise<CompletedOutputScreen | null>
  /** The tab is still in a viewer's layout, or its process still runs while that layout catches up. */
  paneExists(pane: ProgramPane): boolean
}

/** One pane and the one PTY incarnation it ran; a late exit of any other incarnation is ignored. */
type ProgramExit = { cause: TerminalExitCause; output?: TerminalCompletedOutput }

type ProgramPaneRecord = ProgramPane & {
  incarnationId: string | null
  committed: boolean
  /** Exits seen before the reply named this pane's incarnation, kept until it does. */
  pendingExits: Map<string | null, ProgramExit>
  exit: { cause: TerminalExitCause; incarnationId: string | null } | null
  /** Settles once the exited pane's last screen is captured. */
  capture: Promise<void> | null
  completed: CompletedProgramOutput | null
  releaseModel: (() => void) | null
  stopObserving: (() => void) | null
}

function paneKey(tabId: string, leafId: string): string {
  return `${tabId}\0${leafId}`
}

/**
 * Panes that ran one program: each keeps its process's last screen and exit code in memory, from
 * an exit before the create replied through Close, replacement, restart or workspace removal.
 * Nothing here reaches disk, and each record is dropped with its pane.
 */
export class CompletedProgramPanes {
  private readonly byPtyId = new Map<string, ProgramPaneRecord>()
  private readonly byPane = new Map<string, ProgramPaneRecord>()
  private readonly byTab = new Map<string, Set<ProgramPaneRecord>>()
  private readonly byWorktree = new Map<string, Set<ProgramPaneRecord>>()

  constructor(private readonly host: CompletedProgramPaneHost) {}

  /** From before the spawn, so an exit before the create replies still keeps its screen. */
  track(pane: ProgramPane): void {
    const prior = this.byPtyId.get(pane.ptyId)
    if (prior) {
      this.forget(prior)
    }
    const { worktreeId, tabId, leafId, ptyId } = pane
    const record: ProgramPaneRecord = {
      worktreeId,
      tabId,
      leafId,
      ptyId,
      incarnationId: null,
      committed: false,
      pendingExits: new Map(),
      exit: null,
      capture: null,
      completed: null,
      releaseModel: null,
      stopObserving: null
    }
    this.byPtyId.set(ptyId, record)
    this.indexPane(record)
    record.releaseModel = this.host.holdModelThroughExit(ptyId)
    record.stopObserving = this.host.observeExit(ptyId, ({ cause }, incarnationId, output) => {
      const exit: ProgramExit = { cause, ...(output ? { output } : {}) }
      if (!record.committed) {
        if (!record.pendingExits.has(incarnationId)) {
          record.pendingExits.set(incarnationId, exit)
        }
        return
      }
      if (!record.exit && this.ownIncarnation(record, incarnationId)) {
        this.finishExit(record, incarnationId, exit)
      }
    })
  }

  /** A live program pane a restarted app finds on its daemon; one it already tracks is kept. */
  adopt(pane: ProgramPane, incarnationId: string): boolean {
    if (this.byPtyId.has(pane.ptyId)) {
      return false
    }
    this.track(pane)
    this.commit(pane.ptyId, { tabId: pane.tabId, incarnationId })
    return true
  }

  /** The create replied: binds its incarnation and the tab it landed in, then keeps that
   *  incarnation's exit if it already came; exits of any other incarnation are dropped. */
  commit(ptyId: string, started: { tabId: string; incarnationId: string | null }): void {
    const record = this.byPtyId.get(ptyId)
    if (!record || record.committed) {
      return
    }
    if (record.tabId !== started.tabId) {
      this.unindexPane(record)
      record.tabId = started.tabId
      this.indexPane(record)
    }
    record.incarnationId = started.incarnationId
    record.committed = true
    let own: [string | null, ProgramExit] | undefined
    for (const entry of record.pendingExits) {
      if (this.ownIncarnation(record, entry[0])) {
        own = entry
        break
      }
    }
    record.pendingExits.clear()
    if (own) {
      this.finishExit(record, own[0], own[1])
    }
  }

  private finishExit(
    record: ProgramPaneRecord,
    incarnationId: string | null,
    exit: ProgramExit
  ): void {
    record.exit = { cause: exit.cause, incarnationId }
    record.stopObserving?.()
    record.stopObserving = null
    record.capture = this.captureCompleted(record, exit.output).catch((error: unknown) => {
      console.warn('[program-pane] could not keep the finished screen:', error)
    })
  }

  abandon(ptyId: string): void {
    const record = this.byPtyId.get(ptyId)
    if (record) {
      this.forget(record)
    }
  }

  ownsPane(ptyId: string): boolean {
    return this.byPtyId.has(ptyId)
  }

  hasExited(ptyId: string, incarnationId?: string): boolean {
    const exit = this.byPtyId.get(ptyId)?.exit
    return !!exit && (incarnationId === undefined || exit.incarnationId === incarnationId)
  }

  ptyForPane(tabId: string, leafId: string): string | undefined {
    return this.byPane.get(paneKey(tabId, leafId))?.ptyId
  }

  /** A finished pane's last screen and exit code; null for a live, closed or unknown one. */
  completedOutput(ptyId: string): CompletedProgramOutput | null {
    const record = this.byPtyId.get(ptyId)
    return record && this.isCurrent(record) ? record.completed : null
  }

  /** The same, waiting for a capture already underway, so a viewer of a just-ended pane gets it. */
  async settledCompletedOutput(ptyId: string): Promise<CompletedProgramOutput | null> {
    const record = this.byPtyId.get(ptyId)
    if (!record || !this.isCurrent(record)) {
      return null
    }
    await record.capture
    return this.byPtyId.get(ptyId) === record ? record.completed : null
  }

  /** The pane closed, or another PTY (or incarnation) took it. */
  retirePane(
    tabId: string,
    leafId: string,
    replacementPtyId?: string,
    incarnationId?: string
  ): void {
    const record = this.byPane.get(paneKey(tabId, leafId))
    if (
      record &&
      (record.ptyId !== replacementPtyId ||
        (incarnationId && record.incarnationId && record.incarnationId !== incarnationId))
    ) {
      this.forget(record)
    }
  }

  retireTab(tabId: string): void {
    for (const record of this.byTab.get(tabId) ?? []) {
      this.forget(record)
    }
  }

  /** Retires a removed workspace's panes and returns their PTY ids. */
  retireWorktree(worktreeId: string): string[] {
    const retired: string[] = []
    for (const record of this.byWorktree.get(worktreeIdentityKey(worktreeId)) ?? []) {
      retired.push(record.ptyId)
      this.forget(record)
    }
    return retired
  }

  worktreeIds(): string[] {
    const ids: string[] = []
    for (const records of this.byWorktree.values()) {
      const first = records.values().next()
      if (!first.done) {
        ids.push(first.value.worktreeId)
      }
    }
    return ids
  }

  private async captureCompleted(
    record: ProgramPaneRecord,
    ownerOutput?: TerminalCompletedOutput
  ): Promise<void> {
    const exit = record.exit
    if (!exit) {
      return
    }
    try {
      const output =
        ownerOutput ?? (await fitCompletedOutput((rows) => this.host.readModel(record.ptyId, rows)))
      if (this.byPtyId.get(record.ptyId) !== record) {
        return
      }
      record.completed = {
        ...(output ?? { data: '', cols: 80, rows: 24, truncated: false }),
        ...completedProgramExit(exit.cause)
      }
    } finally {
      record.releaseModel?.()
      record.releaseModel = null
    }
  }

  /** A committed pane is current while its tab is open; closing the tab ends it for every viewer. */
  private isCurrent(record: ProgramPaneRecord): boolean {
    if (!record.committed || this.host.paneExists(record)) {
      return true
    }
    this.forget(record)
    return false
  }

  private ownIncarnation(record: ProgramPaneRecord, incarnationId: string | null): boolean {
    return (
      record.incarnationId === null ||
      incarnationId === null ||
      record.incarnationId === incarnationId
    )
  }

  private forget(record: ProgramPaneRecord): void {
    if (this.byPtyId.get(record.ptyId) === record) {
      this.byPtyId.delete(record.ptyId)
    }
    this.unindexPane(record)
    record.completed = null
    record.pendingExits.clear()
    record.stopObserving?.()
    record.stopObserving = null
    record.releaseModel?.()
    record.releaseModel = null
  }

  private indexPane(record: ProgramPaneRecord): void {
    // A new program in the same pane replaces the previous one's record.
    const previous = this.byPane.get(paneKey(record.tabId, record.leafId))
    if (previous && previous !== record) {
      this.forget(previous)
    }
    this.byPane.set(paneKey(record.tabId, record.leafId), record)
    const panes = this.byTab.get(record.tabId) ?? new Set<ProgramPaneRecord>()
    panes.add(record)
    this.byTab.set(record.tabId, panes)
    const worktreeKey = worktreeIdentityKey(record.worktreeId)
    const worktreePanes = this.byWorktree.get(worktreeKey) ?? new Set<ProgramPaneRecord>()
    worktreePanes.add(record)
    this.byWorktree.set(worktreeKey, worktreePanes)
  }

  private unindexPane(record: ProgramPaneRecord): void {
    const key = paneKey(record.tabId, record.leafId)
    if (this.byPane.get(key) === record) {
      this.byPane.delete(key)
    }
    const panes = this.byTab.get(record.tabId)
    if (panes?.delete(record) && panes.size === 0) {
      this.byTab.delete(record.tabId)
    }
    const worktreeKey = worktreeIdentityKey(record.worktreeId)
    const worktreePanes = this.byWorktree.get(worktreeKey)
    if (worktreePanes?.delete(record) && worktreePanes.size === 0) {
      this.byWorktree.delete(worktreeKey)
    }
  }
}
