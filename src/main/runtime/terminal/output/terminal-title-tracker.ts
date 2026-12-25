import { OrcaRuntimeWithEmitDaemonPtyTransientFact } from './terminal-transient-facts'
import { CommandCodeCompletion } from './command-code-completion'
import { TerminalScreenIdle } from './terminal-screen-idle'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { getDecorativeTitleGateKey } from '../../../../shared/agent-status/title/agent-decorative-title-signature'
import { shouldEmitTitleFactForFrame } from './decorative-title-fact-emission'
import type { RuntimePtyTitleTrackerEntry } from '../records/runtime-terminal-state-records'
import {
  type TerminalTitleFactMeta,
  createTerminalTitleTracker
} from '../../../../shared/terminal/output/terminal-output-side-effects'
import type { AgentStatus } from '../../../../shared/agent-status/title/agent-title-core'
import { resolveTerminalTitlePolicyAgentType } from '../../../../shared/agent-status/title/terminal-title-agent-type'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { titleAfterConfirmedShell } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-title-reset'
import type { LaunchedAgentForeground } from '../wait/launched-agent-foreground'
import type { TerminalGitHubPRLink } from '../../../../shared/terminal/links/terminal-github-pr-link-detector'

export abstract class OrcaRuntimeWithGetUnpersistedTrackedTitleForPty extends OrcaRuntimeWithEmitDaemonPtyTransientFact {
  protected abstract applyTrackedPtyTitle(
    ptyId: string,
    rawTitle: string,
    normalizedTitle: string,
    meta?: TerminalTitleFactMeta,
    options?: { statusOnly?: boolean }
  ): boolean
  protected abstract confirmPtyAgentExit(ptyId: string, recoverCompletedHook?: boolean): void
  protected abstract classifyPtyTitleStatus(ptyId: string, rawTitle: string): AgentStatus | null
  protected abstract applyPtyProgramActivity(ptyId: string, activity: AgentStatus | null): void

  protected abstract onTitleAgentStatusChanged(): void
  protected abstract hookReportsTurns(ptyId: string): boolean
  protected abstract nextTitleObservationSequence(): number
  abstract readLaunchedAgentForeground(
    ptyId: string,
    agent: TuiAgent | null
  ): Promise<LaunchedAgentForeground>

  protected readonly commandCodeCompletion = new CommandCodeCompletion({
    getPty: (ptyId) => this.ptysById.get(ptyId),
    targetsOf: (ptyId) => this.paneAttribution.statusTargets(ptyId),
    isStoppedReversibly: (ptyId) => this.isStoppedReversibly(ptyId),
    readStatusRow: (paneKey) => this.getAgentStatusSnapshotForPaneFn?.(paneKey)[0],
    publishStatus: (event) => this.onTerminalAgentStatus?.(event),
    recordFact: (ptyId, fact) => this.recordTerminalSideEffectFact(ptyId, fact)
  })

  protected readonly screenIdle = new TerminalScreenIdle({
    getPty: (ptyId) => this.ptysById.get(ptyId),
    isHandingMailTo: (ptyId) =>
      this.orchestrationMailboxPointerDelivery.hasFlight(ptyId) ||
      this.orchestrationMailboxDeliveryTarget.isProbing(ptyId),
    reapplyTitleStatus: (ptyId, title) => {
      if (this.applyTrackedPtyTitle(ptyId, title, title, undefined, { statusOnly: true })) {
        this.touchMobileSessionSnapshotsForPty(ptyId)
      }
    }
  })

  protected releaseScreenIdle(ptyId: string, inFront: TerminalAgent | null): void {
    this.screenIdle.release(ptyId, inFront)
  }

  /** An exited agent can leave its title behind; with the shell proven in front, the pane shows its
   *  tab's default title until the next title arrives. */
  protected async clearAgentTitleAtShell(ptyId: string): Promise<void> {
    const title = this.getTrackedDisplayTitleForPty(ptyId)
    const agent = title ? resolveTerminalTitlePolicyAgentType(title) : null
    if (agent === null) {
      return
    }
    const observed = this.ptyTitleTrackersByPtyId.get(ptyId)?.lastTitle
    const foreground = await this.readLaunchedAgentForeground(
      ptyId,
      isTuiAgent(agent) ? agent : null
    )
    const pty = this.ptysById.get(ptyId)
    if (
      foreground !== 'shell' ||
      !pty ||
      this.ptyTitleTrackersByPtyId.get(ptyId)?.lastTitle !== observed
    ) {
      return
    }
    const { tabId } = this.paneOfPty(pty)
    const tab = this.getWorkspaceSessionForWorktree(pty.worktreeId)?.tabsByWorktree[
      pty.worktreeId
    ]?.find((candidate) => candidate.id === tabId)
    const shellTitle = titleAfterConfirmedShell(title, tab?.defaultTitle)
    if (shellTitle === null) {
      return
    }
    pty.titleDisplayClear = {
      title: shellTitle,
      observedAt: this.nextTitleObservationSequence(),
      observedAtEpochMs: Date.now()
    }
    this.onTitleAgentStatusChanged()
    this.mobileSessionTabsAgentStatusHeartbeat.observeSemanticTitle(ptyId)
    this.touchMobileSessionSnapshotsForPty(ptyId)
  }

  protected getUnpersistedTrackedTitleForPty(ptyId: string | null): string | null {
    if (!ptyId || this.getTrackedRawTitleForPty(ptyId) !== null) {
      return null
    }
    // Why: a manual title is authoritative until explicitly cleared with null.
    const pty = this.ptysById.get(ptyId)
    if (pty && pty.title !== null) {
      return null
    }
    return this.ptyTitleTrackersByPtyId.get(ptyId)?.tracker.getLastNormalizedTitle() ?? null
  }

  /** Synthetic hook titles bypass both xterms; mobile snapshots must prefer main's tracker over serialized lastTitle. */
  protected preferTrackedLastTitle<T extends { lastTitle?: string }>(
    ptyId: string,
    snapshot: T
  ): T {
    const tracked = this.getTrackedDisplayTitleForPty(ptyId)
    if (!tracked) {
      return snapshot
    }
    return { ...snapshot, lastTitle: tracked }
  }

  /** Decorative comparison key: only recognized agent titles fold spinner frames. */
  protected makeDecorativeTitleGateKey(rawTitle: string, normalizedTitle: string): string {
    return getDecorativeTitleGateKey(rawTitle, normalizedTitle)
  }

  protected getOrCreatePtyTitleTrackerEntry(ptyId: string): RuntimePtyTitleTrackerEntry {
    const existing = this.ptyTitleTrackersByPtyId.get(ptyId)
    if (existing) {
      return existing
    }
    // Seed cold trackers from persisted titles for completion/stale-working timers; prefer an existing display clear so retired spinners stay retired.
    const pty = this.ptysById.get(ptyId)
    let initialTitle = pty?.titleDisplayClear?.title ?? pty?.lastOscTitle ?? null
    if (initialTitle === null) {
      for (const leaf of this.getLeavesForPty(ptyId)) {
        if (leaf.lastOscTitle) {
          initialTitle = leaf.lastOscTitle
          break
        }
      }
    }
    const tracker = createTerminalTitleTracker(
      {
        onTitle: (normalizedTitle, rawTitle, meta) => {
          const live = this.ptyTitleTrackersByPtyId.get(ptyId)
          const gateKey = this.makeDecorativeTitleGateKey(rawTitle, normalizedTitle)
          const decorativeOnly = live?.lastMobileTitleGateKey === gateKey
          if (!decorativeOnly && !meta?.staleWorkingTitleClear) {
            void this.recheckHookAgentPresenceForPty(ptyId)
          }
          if (live) {
            live.lastMobileTitleGateKey = gateKey
            if (!meta?.staleWorkingTitleClear) {
              live.lastTitle = { raw: rawTitle, normalized: normalizedTitle }
            }
          }
          // Suppress decorative side-effect churn one hop before renderer dedupe; repeats still heartbeat (decorative-title-fact-emission.ts).
          const nowMs = Date.now()
          if (
            shouldEmitTitleFactForFrame({
              decorativeOnly,
              staleWorkingTitleClear: meta?.staleWorkingTitleClear === true,
              lastEmittedAtMs: live?.lastTitleFactAtMs ?? null,
              nowMs
            })
          ) {
            if (live) {
              live.lastTitleFactAtMs = nowMs
            }
            this.recordTerminalSideEffectFact(ptyId, {
              kind: 'title',
              normalizedTitle,
              rawTitle,
              ...(meta?.staleWorkingTitleClear ? { staleWorkingTitleClear: true } : {})
            })
          }
          const changed = this.applyTrackedPtyTitle(ptyId, rawTitle, normalizedTitle, meta)
          const identityOnlyTitle = this.isLiveCursorNativeTitle(rawTitle, meta)
          const tracksReplicatedStatus =
            live?.applyingChunk === true && this.mobileSessionTabListeners.size > 0
          const titleStatus = tracksReplicatedStatus
            ? this.classifyPtyTitleStatus(ptyId, rawTitle)
            : null
          if (
            tracksReplicatedStatus &&
            decorativeOnly &&
            !this.ptyForegroundAgent.hasDelayedSnapshot(ptyId) &&
            (titleStatus === 'working' || titleStatus === 'permission')
          ) {
            // Normalized Pi/Gemini/Grok frames still renew the replicated status lease.
            this.mobileSessionTabsAgentStatusHeartbeat.scheduleDecorativeHeartbeat(ptyId)
          }
          // Why: an identity-only cursor title records nothing, but the tracker
          // title is that pane's only Cursor identity and must still fan out (#10258).
          if (!changed && !identityOnlyTitle) {
            return
          }
          if (live?.applyingChunk) {
            // Synthetic spinner glyphs tick ~12.5Hz; update cheap title records without publishing whole mobile snapshots.
            if (!decorativeOnly) {
              this.mobileSessionTabsAgentStatusHeartbeat.observeSemanticTitle(ptyId)
              live.chunkTouchedSessionTabs = true
            }
          } else {
            // Stale-working-title timer path — fires between chunks, so the
            // per-chunk batching in onPtyData cannot pick it up.
            this.mobileSessionTabsAgentStatusHeartbeat.observeSemanticTitle(ptyId)
            this.touchMobileSessionSnapshotsForPty(ptyId)
          }
        },
        // Why: agent transitions and bells become pty:sideEffect facts —
        // main is the single byte parser for local/SSH PTYs; the renderer
        // store handler decides what the facts mean (notification policy).
        onAgentBecameWorking: () => {
          this.orchestrationMailboxPointerDelivery.holds.agentTurnChanged(ptyId)
          this.recordTerminalSideEffectFact(ptyId, { kind: 'agent-working' })
        },
        onAgentBecameIdle: (title, meta) => {
          // A stale title is a guess that the turn ended: an agent's own hook row knows better.
          const outrankedGuess = meta?.staleWorkingTitleClear && this.hookReportsTurns(ptyId)
          if (meta?.status !== 'permission' && !outrankedGuess) {
            this.orchestrationMailboxPointerDelivery.holds.titleRested(ptyId)
          }
          this.recordTerminalSideEffectFact(ptyId, {
            kind: 'agent-idle',
            title,
            ...(meta?.status ? { status: meta.status } : {}),
            ...(meta?.staleWorkingTitleClear ? { staleWorkingTitleClear: true } : {})
          })
        },
        onAgentExited: () => {
          this.confirmPtyAgentExit(ptyId)
        },
        onProgramActivity: (activity) => {
          this.applyPtyProgramActivity(ptyId, activity)
        },
        onCommandStarted: () => {
          this.noteCommandStarted(ptyId)
          this.openCodeRunLifetime.onCommandStarted(ptyId)
        },
        onCommandFinished: (exitCode: number | null) => {
          this.noteCommandFinished(ptyId, exitCode)
        },
        onBell: () => {
          this.recordTerminalSideEffectFact(ptyId, { kind: 'bell' })
        },
        onPrLink: (link: TerminalGitHubPRLink) => {
          this.recordTerminalSideEffectFact(ptyId, { kind: 'pr-link', link })
        },
        // Why: hidden-delivery-gated views never see 2031 bytes; facts keep their theme registry truthful.
        onMode2031Subscribe: () => {
          this.recordTerminalSideEffectFact(ptyId, { kind: '2031-subscribe' })
        },
        onMode2031Unsubscribe: () => {
          this.recordTerminalSideEffectFact(ptyId, { kind: '2031-unsubscribe' })
        }
      },
      initialTitle !== null ? { initialTitle } : {}
    )
    tracker.setTransientSideEffectScanningEnabled(this.terminalSideEffectConsumerAvailable)
    const entry: RuntimePtyTitleTrackerEntry = {
      tracker,
      applyingChunk: false,
      lastMobileTitleGateKey: null,
      lastTitleFactAtMs: null,
      chunkTouchedSessionTabs: false,
      pendingFacts: [],
      afterFacts: [],
      commandCodeDetector: this.commandCodeCompletion.createDetector(
        ptyId,
        this.terminalSpawnCommandsByPtyId.get(ptyId) ?? null
      ),
      programActivity: null,
      // The persisted title is already normalized, so it stands for both forms.
      lastTitle: initialTitle !== null ? { raw: initialTitle, normalized: initialTitle } : null
    }
    this.ptyTitleTrackersByPtyId.set(ptyId, entry)
    return entry
  }
}
