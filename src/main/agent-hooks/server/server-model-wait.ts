import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import {
  MAX_TIMER_DELAY_MS,
  SilenceSleepTracker,
  WORKER_MODEL_WAIT_MS
} from '../../runtime/orchestration/workers/turn-stops/worker-command-deadline-policy'
import {
  clearWaitStall,
  createTerminalWaitState,
  readRawToolInfo,
  runTerminalCommandWait,
  updateTerminalWaitTools,
  type TerminalCommandWait,
  type TerminalCommandWaitState
} from './server-model-wait-command'
export type { TerminalCommandWait }
import { PaneTimers } from './program-status/pane-timers'
import { AgentHookServerIngestNormalization } from './server-ingest-normalization'
import type { IncomingAgentHookEvent, NormalizedLocalHook } from './server-types'
import { isValidPaneKey, paneCacheKeyMatchesTab } from './server-status-identity'

type ModelWaitHookEvent = Pick<
  AgentHookEventPayload | IncomingAgentHookEvent,
  'paneKey' | 'toolAgentId' | 'toolUseId' | 'providerSession'
> & { toolName?: string; toolInput?: string }

/** Model time, the stopwatch Claude's hooks can keep: a turn is open, no lead tool runs, no one is asked. */
export type TerminalModelWait = {
  /** The pane's last hook: the stopwatch's start. */
  since: number
  turnKey: string
  /** A lead tool looks open, but this Claude never sent PostToolBatch, which closes tools whose
   *  PostToolUse never came (older Claude, or one long run): only the screen can say it still runs. */
  toolMaybeOpen: boolean
  /** False once a hook moved the stopwatch, or the turn ended, after this look began. */
  stillWaiting: () => boolean
  /** The screen shows a tool running: model time can only start after it. */
  toolSeenRunning: () => void
  /** The lead Claude's transcript, as its last hook named it. */
  transcriptPath?: string
  /** True once per stretch: a repeat look's notice is already in mail, so it needs no read. */
  firstTranscriptLook: () => boolean
  /** Registers a disposer called when this stretch ends or its pane is torn down. */
  onCleared?: (clear: () => void) => void
  /** Set when a batching pane is blocked on a foreground command (uses deadline wake instead of 10m model wait). */
  commandWait?: TerminalCommandWait
}

export const TERMINAL_MODEL_WAIT_MS = WORKER_MODEL_WAIT_MS

type PaneModelWait = TerminalCommandWaitState & {
  /** The lead's Claude session: a nested `claude -p` in its Bash tool shares the pane key. */
  session?: string
  transcriptPath?: string
  /** The stretch (its `since`) whose transcript was read. */
  transcriptReadSince?: number
  /** Disposer for this pane's recorded model-wait stall entry, if any. */
  clearStall?: () => void
}

const TURN_ENDS = new Set(['Stop', 'StopFailure', 'SessionEnd'])

/** Terminal Claude's model time, from its own hooks: every hook restarts one pane timer. When it
 *  runs out while the pane's row is working and no lead tool is open, the terminal lifecycle reads
 *  the screen, since Claude fires no hook while a reply streams. */
export abstract class AgentHookServerModelWait extends AgentHookServerIngestNormalization {
  private readonly modelWaits = new Map<string, PaneModelWait>()
  private readonly modelWaitTimers = new PaneTimers()
  /** Panes whose Claude has sent PostToolBatch: an open tool there is tool time, in every turn. */
  private readonly batchingPanes = new Set<string>()
  private readonly sleepTracker = new SilenceSleepTracker(Date.now, () => this.rescheduleAllWaits())

  protected override normalizeLocalHookPayload(
    source: AgentHookSource,
    body: unknown,
    isReplay = false
  ): NormalizedLocalHook {
    const normalized = super.normalizeLocalHookPayload(source, body, isReplay)
    const { event } = normalized
    if (source !== 'claude' || !event?.hookEventName) {
      return normalized
    }
    const name = event.hookEventName
    const toolInfo = readRawToolInfo(body)
    return {
      ...normalized,
      onAccepted: () => {
        normalized.onAccepted?.()
        this.observeModelWaitHook(event, name, toolInfo)
      }
    }
  }

  protected observeRemoteModelWaitHook(
    event: ModelWaitHookEvent & {
      source?: AgentHookSource
      hookEventName?: string
      isReplay?: boolean
    }
  ): void {
    if (event.source !== 'claude' || !event.hookEventName) {
      return
    }
    const paneKey = this.resolvePaneKeyAlias(event.paneKey)
    // A cached replay after relay reconnect must not clear an active stall or reset `since`.
    if (
      event.isReplay === true &&
      !TURN_ENDS.has(event.hookEventName) &&
      this.modelWaits.has(paneKey)
    ) {
      return
    }
    this.observeModelWaitHook(event, event.hookEventName)
  }

  protected observeModelWaitHook(
    event: ModelWaitHookEvent,
    name: string,
    toolInfo?: { label?: string; timeoutMs?: number }
  ): void {
    const paneKey = this.resolvePaneKeyAlias(event.paneKey)
    const lead = event.toolAgentId === undefined
    if (this.fromNestedSession(paneKey, event)) {
      return
    }
    if (lead && TURN_ENDS.has(name)) {
      this.endModelWait(paneKey)
      if (name === 'SessionEnd') {
        this.batchingPanes.delete(paneKey)
      }
      return
    }
    const session = event.providerSession?.id
    const now = Date.now()
    if (!lead && !this.modelWaits.has(paneKey)) {
      return
    }
    const wait = this.startModelWait(paneKey, now)
    clearWaitStall(wait)
    wait.since = now
    wait.sleptAtStart = this.sleepTracker.sleptMs(now)
    wait.session = session ?? wait.session
    if (lead) {
      wait.transcriptPath = event.providerSession?.transcriptPath ?? wait.transcriptPath
      updateTerminalWaitTools(wait, this.batchingPanes, name, now, event, toolInfo)
    }
  }

  /** A Claude turn restored working after a restart: a request stalled across it sends no hook. */
  protected override hydrateLastStatusFromDisk(): void {
    super.hydrateLastStatusFromDisk()
    const now = Date.now()
    for (const [paneKey, row] of this.state.lastStatusByPaneKey) {
      if (
        (row.connectionId === null || row.connectionId.startsWith('wsl:')) &&
        row.payload.agentType === 'claude' &&
        row.payload.state === 'working'
      ) {
        this.startModelWait(paneKey, now).tools.set('', { id: '', startedAt: now })
      }
    }
  }

  override transferPaneAuthority(
    ...args: Parameters<AgentHookServerIngestNormalization['transferPaneAuthority']>
  ): void {
    const [fromPaneKey, toPaneKey] = args
    // The owner the move takes the pane's state from, as the base resolves it.
    const from = this.resolvePaneKeyAlias(fromPaneKey)
    super.transferPaneAuthority(...args)
    if (from === toPaneKey || !isValidPaneKey(fromPaneKey) || !isValidPaneKey(toPaneKey)) {
      return
    }
    if (this.batchingPanes.delete(from)) {
      this.batchingPanes.add(toPaneKey)
    }
    const wait = this.modelWaits.get(from)
    if (!wait) {
      return
    }
    this.modelWaits.delete(from)
    clearWaitStall(this.modelWaits.get(toPaneKey))
    wait.paneKey = toPaneKey
    this.modelWaits.set(toPaneKey, wait)
    this.modelWaitTimers.move(from, toPaneKey)
    // A wait whose timer already fired (its screen look still running) needs one at its new key.
    this.modelWaitTimers.deferUnlessPending(
      toPaneKey,
      wait.since + TERMINAL_MODEL_WAIT_MS - Date.now(),
      (key) => {
        void this.modelWaitElapsed(key)
      }
    )
  }

  // A pane's row cleared mid-turn (a tmux republish) keeps its wait; its timer drops one at rest.
  override dropStatusEntriesByTabPrefix(tabId: string): void {
    for (const paneKey of [...this.modelWaits.keys(), ...this.batchingPanes]) {
      if (paneCacheKeyMatchesTab(paneKey, tabId)) {
        this.endModelWait(paneKey)
        this.batchingPanes.delete(paneKey)
      }
    }
    super.dropStatusEntriesByTabPrefix(tabId)
  }

  protected override clearPaneProcessState(paneKey: string): void {
    this.endModelWait(paneKey)
    this.batchingPanes.delete(paneKey)
    super.clearPaneProcessState(paneKey)
  }

  protected clearModelWaits(): void {
    this.modelWaits.forEach(clearWaitStall)
    this.modelWaits.clear()
    this.modelWaitTimers.clear()
    this.batchingPanes.clear()
    this.sleepTracker.deactivate()
  }

  private rescheduleAllWaits(): void {
    for (const paneKey of this.modelWaits.keys()) {
      this.modelWaitTimers.cancel(paneKey)
      this.modelWaitTimers.deferUnlessPending(paneKey, 0, (k) => void this.modelWaitElapsed(k))
    }
  }

  /** One timer per pane: a hook only moves `since`, and the timer finds the rest when it runs. */
  private startModelWait(paneKey: string, now: number): PaneModelWait {
    this.sleepTracker.activate()
    const wait =
      this.modelWaits.get(paneKey) ??
      createTerminalWaitState(paneKey, now, this.sleepTracker.sleptMs(now))
    this.modelWaits.set(paneKey, wait)
    this.modelWaitTimers.deferUnlessPending(
      paneKey,
      TERMINAL_MODEL_WAIT_MS,
      (k) => void this.modelWaitElapsed(k)
    )
    return wait
  }

  private endModelWait(paneKey: string): void {
    clearWaitStall(this.modelWaits.get(paneKey))
    this.modelWaits.delete(paneKey)
    this.modelWaitTimers.cancel(paneKey)
    if (this.modelWaits.size === 0) {
      this.sleepTracker.deactivate()
    }
  }

  private async modelWaitElapsed(paneKey: string): Promise<void> {
    const wait = this.modelWaits.get(paneKey)
    if (!wait || this.sleepTracker.isSuspended()) {
      return
    }
    const rearm = (delayMs: number) =>
      this.modelWaitTimers.deferUnlessPending(
        paneKey,
        Math.min(MAX_TIMER_DELAY_MS, Math.max(0, delayMs)),
        (key) => {
          void this.modelWaitElapsed(key)
        }
      )
    const status = this.state.lastStatusByPaneKey.get(paneKey)?.payload
    if (status?.state !== 'working' || status.workingMode === 'monitoring') {
      return this.endModelWait(paneKey)
    }
    const now = Date.now()
    const sleptNow = this.sleepTracker.sleptMs(now)
    const awakeElapsed = Math.max(0, now - wait.since - Math.max(0, sleptNow - wait.sleptAtStart))
    if (wait.tools.size > 0 && this.batchingPanes.has(paneKey)) {
      await runTerminalCommandWait({
        paneKey,
        wait,
        now,
        sleepTracker: this.sleepTracker,
        isCurrent: () => this.modelWaits.get(paneKey) === wait,
        onToolSeenRunning: () => {
          clearWaitStall(wait)
          wait.since = Date.now()
          wait.sleptAtStart = this.sleepTracker.sleptMs(wait.since)
        },
        check: this.terminalPaneLifecycle?.modelWaitElapsed,
        rearm,
        end: () => this.endModelWait(paneKey)
      })
      return
    }
    const remaining = TERMINAL_MODEL_WAIT_MS - awakeElapsed
    if (remaining > 0) {
      rearm(remaining)
      return
    }
    const { since } = wait
    const check = this.terminalPaneLifecycle?.modelWaitElapsed
    const keep = check
      ? await check(paneKey, {
          since,
          turnKey: wait.turnKey,
          toolMaybeOpen: wait.tools.size > 0,
          stillWaiting: () => this.modelWaits.get(wait.paneKey) === wait && wait.since === since,
          toolSeenRunning: () => {
            clearWaitStall(wait)
            wait.since = Date.now()
            wait.sleptAtStart = this.sleepTracker.sleptMs(wait.since)
          },
          ...(wait.transcriptPath ? { transcriptPath: wait.transcriptPath } : {}),
          firstTranscriptLook: () => {
            const first = wait.transcriptReadSince !== wait.since
            wait.transcriptReadSince = wait.since
            return first
          },
          onCleared: (clear) => {
            if (this.modelWaits.get(wait.paneKey) !== wait || wait.since !== since) {
              clear()
              return
            }
            wait.clearStall?.()
            wait.clearStall = clear
          }
        }).catch(() => false)
      : false
    if (this.modelWaits.get(paneKey) !== wait) {
      return
    }
    if (keep) {
      rearm(TERMINAL_MODEL_WAIT_MS)
    } else {
      this.endModelWait(paneKey)
    }
  }

  private fromNestedSession(paneKey: string, event: ModelWaitHookEvent): boolean {
    const known = this.modelWaits.get(paneKey)
    const session = event.providerSession?.id
    return Boolean(known?.session && session && session !== known.session && known.tools.size > 0)
  }
}
