import {
  type AgentIdleEdgeMeta,
  createTerminalTitleTracker,
  type TerminalTitleFactMeta,
  type TerminalTitleTracker
} from '#shared/terminal/output/terminal-output-side-effects'
import type { TerminalSideEffectFact } from '#shared/terminal/output/terminal-side-effect-facts'
import type { RuntimePtyTitleTrackerEntry } from '../records/runtime-terminal-state-records'
import { classifyAgentTitle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { shouldEmitTitleFactForFrame } from './decorative-title-fact-emission'
import type { ObservedTerminalTitles } from './observed-terminal-titles'
import type { PtyOutputIngestionDeps } from './pty-output-ingestion-contract'
import type { ShellCommandMarks } from './shell-command-marks'

/** Follows each terminal's titles, bells and marks, and turns them into records and facts for the window. */
export class TerminalTitleTrackers {
  constructor(
    private readonly deps: PtyOutputIngestionDeps,
    private readonly titles: ObservedTerminalTitles,
    private readonly shellCommandMarks: ShellCommandMarks
  ) {}

  getOrCreate(ptyId: string): RuntimePtyTitleTrackerEntry {
    const { records, output } = this.deps
    const existing = output.titleTrackers.get(ptyId)
    if (existing) {
      return existing
    }
    const initialTitle = this.lastKnownTitle(ptyId)
    const tracker = this.createTracker(ptyId, initialTitle)
    tracker.setTransientSideEffectScanningEnabled(output.terminalSideEffects.hasConsumer)
    const entry: RuntimePtyTitleTrackerEntry = {
      tracker,
      applyingChunk: false,
      lastMobileTitleGateKey: null,
      lastTitleFactAtMs: null,
      chunkTouchedSessionTabs: false,
      pendingFacts: [],
      afterFacts: [],
      commandCodeDetector: output.commandCodeCompletion.createDetector(
        ptyId,
        records.spawnCommandOf(ptyId) ?? null
      ),
      programActivity: null,
      // The persisted title is already normalized, so it stands for both forms.
      lastTitle: initialTitle !== null ? { raw: initialTitle, normalized: initialTitle } : null,
      mode2031: null
    }
    output.setTitleTracker(ptyId, entry)
    return entry
  }

  /** Also stops the stale-title timer, so that it cannot fire into pruned records. */
  dispose(ptyId: string): void {
    const { events, output, agents, layout, tabs } = this.deps
    output.commandCodeCompletion.cancel(ptyId)
    output.observeClaudeTerminalEvidence(ptyId, { kind: 'reset' })
    output.titleTrackers.get(ptyId)?.tracker.dispose()
    output.forgetTitleTracker(ptyId)
    agents.ptyForegroundAgent.forget(ptyId)
    agents.openCodeRunLifetime.forgetPty(ptyId)
    this.shellCommandMarks.forget(ptyId)
    tabs.agentStatusHeartbeat.removePty(ptyId)
    events.clientEvents.clearPtyTitleGate(ptyId)
    // Its tracker may have held the pane's only shown title; the flush reads it after teardown.
    layout.markPaneLiveTitlesDirty(ptyId)
  }

  /** Seeds a cold tracker, so its completion and stale-working timers know what the pane showed. A
   *  display clear wins: a spinner it retired stays retired. */
  private lastKnownTitle(ptyId: string): string | null {
    const { records } = this.deps
    const pty = records.ptysById.get(ptyId)
    const title = pty?.titleDisplayClear?.title ?? pty?.lastOscTitle ?? null
    if (title !== null) {
      return title
    }
    const titledLeaf = records.getLeavesForPty(ptyId).find((leaf) => leaf.lastOscTitle)
    return titledLeaf?.lastOscTitle ?? null
  }

  private createTracker(ptyId: string, initialTitle: string | null): TerminalTitleTracker {
    const { agents, mail, workers } = this.deps
    const record = (fact: TerminalSideEffectFact) => this.recordFact(ptyId, fact)
    return createTerminalTitleTracker(
      {
        onTitle: (normalized, raw, meta) => this.observeTitle(ptyId, normalized, raw, meta),
        onAgentBecameWorking: () => {
          mail.orchestrationMailboxPointerDelivery.holds.agentTurnChanged(ptyId)
          record({ kind: 'agent-working' })
        },
        onAgentBecameIdle: (title, meta) => this.observeIdle(ptyId, title, meta),
        onAgentExited: () => {
          workers.confirmPtyAgentExit(ptyId)
        },
        onProgramActivity: (activity) => this.titles.applyProgramActivity(ptyId, activity),
        onCommandStarted: () => {
          this.shellCommandMarks.noteStarted(ptyId)
          agents.openCodeRunLifetime.onCommandStarted(ptyId)
        },
        onCommandFinished: (exitCode) => this.shellCommandMarks.noteFinished(ptyId, exitCode),
        onBell: () => record({ kind: 'bell' }),
        onPrLink: (link) => record({ kind: 'pr-link', link }),
        // A hidden view gets no bytes, so facts keep its theme registry right.
        onMode2031Subscribe: () => record({ kind: '2031-subscribe' }),
        onMode2031Unsubscribe: () => record({ kind: '2031-unsubscribe' })
      },
      initialTitle !== null ? { initialTitle } : {}
    )
  }

  private observeTitle(
    ptyId: string,
    normalizedTitle: string,
    rawTitle: string,
    meta: TerminalTitleFactMeta | undefined
  ): void {
    const { output, workers } = this.deps
    const live = output.titleTrackers.get(ptyId)
    const gateKey = output.makeDecorativeTitleGateKey(rawTitle, normalizedTitle)
    const decorativeOnly = live?.lastMobileTitleGateKey === gateKey
    if (!decorativeOnly && !meta?.staleWorkingTitleClear) {
      void workers.recheckHookAgentPresenceForPty(ptyId)
    }
    if (live) {
      live.lastMobileTitleGateKey = gateKey
      if (!meta?.staleWorkingTitleClear) {
        live.lastTitle = { raw: rawTitle, normalized: normalizedTitle }
      }
    }
    // Noted now: by the command's end, the shell's prompt title can have replaced the agent's.
    if (!meta?.staleWorkingTitleClear && classifyAgentTitle(rawTitle) === 'agent') {
      this.shellCommandMarks.noteAgentTitle(ptyId)
    }
    this.emitTitleFact(ptyId, live, normalizedTitle, rawTitle, meta, decorativeOnly)
    const changed = this.titles.apply(ptyId, rawTitle, normalizedTitle, meta)
    const identityOnly = output.isLiveCursorNativeTitle(rawTitle, meta)
    this.renewReplicatedStatus(ptyId, live, rawTitle, decorativeOnly)
    // An identity-only cursor title records nothing, yet it is all that names Cursor in that pane (#10258).
    if (changed || identityOnly) {
      this.publishToSessionTabs(ptyId, live, decorativeOnly)
    }
  }

  /** Spinner frames are dropped here, before the renderer has to compare them; repeats still go out now and then. */
  private emitTitleFact(
    ptyId: string,
    live: RuntimePtyTitleTrackerEntry | undefined,
    normalizedTitle: string,
    rawTitle: string,
    meta: TerminalTitleFactMeta | undefined,
    decorativeOnly: boolean
  ): void {
    const nowMs = Date.now()
    const emits = shouldEmitTitleFactForFrame({
      decorativeOnly,
      staleWorkingTitleClear: meta?.staleWorkingTitleClear === true,
      lastEmittedAtMs: live?.lastTitleFactAtMs ?? null,
      nowMs
    })
    if (!emits) {
      return
    }
    if (live) {
      live.lastTitleFactAtMs = nowMs
    }
    this.recordFact(ptyId, {
      kind: 'title',
      normalizedTitle,
      rawTitle,
      ...(meta?.staleWorkingTitleClear ? { staleWorkingTitleClear: true } : {})
    })
  }

  /** Spinner frames that change nothing still prove to the phones that the agent is alive. */
  private renewReplicatedStatus(
    ptyId: string,
    live: RuntimePtyTitleTrackerEntry | undefined,
    rawTitle: string,
    decorativeOnly: boolean
  ): void {
    const { output, agents, tabs } = this.deps
    if (live?.applyingChunk !== true || tabs.mobileSessionTabListeners.size === 0) {
      return
    }
    const status = output.classifyPtyTitleStatus(ptyId, rawTitle)
    if (
      decorativeOnly &&
      !agents.ptyForegroundAgent.hasDelayedSnapshot(ptyId) &&
      (status === 'working' || status === 'permission')
    ) {
      tabs.agentStatusHeartbeat.scheduleDecorativeHeartbeat(ptyId)
    }
  }

  private publishToSessionTabs(
    ptyId: string,
    live: RuntimePtyTitleTrackerEntry | undefined,
    decorativeOnly: boolean
  ): void {
    const { tabs } = this.deps
    if (!live?.applyingChunk) {
      // The stale-title timer fires between chunks, where no chunk's publish follows.
      tabs.agentStatusHeartbeat.observeSemanticTitle(ptyId)
      tabs.touchMobileSessionSnapshotsForPty(ptyId)
      return
    }
    // Spinner glyphs tick about 12 times a second: never worth a whole snapshot for the phones.
    if (!decorativeOnly) {
      tabs.agentStatusHeartbeat.observeSemanticTitle(ptyId)
      live.chunkTouchedSessionTabs = true
    }
  }

  private observeIdle(ptyId: string, title: string, meta: AgentIdleEdgeMeta | undefined): void {
    const { agents, mail } = this.deps
    // A stale title is a guess that the turn ended: an agent's own hook row knows better.
    const outrankedGuess = meta?.staleWorkingTitleClear && agents.hookReportsTurns(ptyId)
    if (meta?.status !== 'permission' && !outrankedGuess) {
      mail.orchestrationMailboxPointerDelivery.holds.titleRested(ptyId)
    }
    this.recordFact(ptyId, {
      kind: 'agent-idle',
      title,
      ...(meta?.status ? { status: meta.status } : {}),
      ...(meta?.staleWorkingTitleClear ? { staleWorkingTitleClear: true } : {})
    })
  }

  private recordFact(ptyId: string, fact: TerminalSideEffectFact): void {
    this.deps.output.terminalSideEffects.record(ptyId, fact)
  }
}
