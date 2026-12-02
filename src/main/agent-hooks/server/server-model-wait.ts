import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { PaneTimers } from './program-status/pane-timers'
import { AgentHookServerIngestNormalization } from './server-ingest-normalization'
import type { IncomingAgentHookEvent, NormalizedLocalHook } from './server-types'
import { isValidPaneKey, paneCacheKeyMatchesTab } from './server-status-identity'
import { WORKER_QUIET_TOOL_WAIT_MS } from '../../runtime/orchestration/workers/turn-stops/worker-model-wait-report'
import { holdHostSleepWatch, hostSleptSince, markHostSleep } from '../../power/host-sleep-gap'
import {
  clearWaitStall,
  endPaneModelWait,
  holdSleepWatchForTools,
  newPaneModelWait,
  restartQuiet,
  restartStretch,
  type PaneModelWait
} from './pane-model-wait'

type ModelWaitHookEvent = Pick<
  AgentHookEventPayload | IncomingAgentHookEvent,
  'paneKey' | 'toolAgentId' | 'toolUseId' | 'providerSession'
>

/** Model time, the stopwatch Claude's hooks can keep: a turn is open, no lead tool runs, no one is asked. */
export type TerminalModelWait = {
  /** The pane's last hook: the stopwatch's start. */
  since: number
  /** Start of an open tool's quiet stretch, when a host sleep moved it past `since`. */
  quietFrom?: number
  turnKey: string
  /** A lead tool looks open, but this Claude never sent PostToolBatch, which closes tools whose
   *  PostToolUse never came (older Claude, or one long run): only the screen can say it still runs. */
  toolMaybeOpen: boolean
  quietReported?: boolean
  onQuietReported?: () => void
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
}

export const TERMINAL_MODEL_WAIT_MS = 10 * 60_000

const TURN_ENDS = new Set(['Stop', 'StopFailure', 'SessionEnd'])
const TOOL_ENDS = new Set(['PostToolUse', 'PostToolUseFailure'])

/** Terminal Claude's model time, from its own hooks: every hook restarts one pane timer. When it
 *  runs out while the pane's row is working and no lead tool is open, the terminal lifecycle reads
 *  the screen, since Claude fires no hook while a reply streams. */
export abstract class AgentHookServerModelWait extends AgentHookServerIngestNormalization {
  private readonly modelWaits = new Map<string, PaneModelWait>()
  private readonly modelWaitTimers = new PaneTimers()
  /** Panes whose Claude has sent PostToolBatch: an open tool there is tool time, in every turn. */
  private readonly batchingPanes = new Set<string>()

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
    // Only a hook the pane's status took: a nested CLI's refused Stop must not end the lead's turn.
    // A replay after a restart counts too: a request stalled across it sends no hook of its own.
    return {
      ...normalized,
      onAccepted: () => {
        normalized.onAccepted?.()
        this.observeModelWaitHook(event, name)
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

  protected observeModelWaitHook(event: ModelWaitHookEvent, name: string): void {
    const paneKey = this.resolvePaneKeyAlias(event.paneKey)
    const lead = event.toolAgentId === undefined
    // A nested Claude run by the lead's open tool is that tool's work, not the lead's turn.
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
    // A subagent's or background task's hook after the turn ended opens no model time.
    if (!lead && !this.modelWaits.has(paneKey)) {
      return
    }
    const wait = this.startModelWait(paneKey, now)
    clearWaitStall(wait)
    restartStretch(wait, now)
    wait.session = session ?? wait.session
    if (lead) {
      wait.transcriptPath = event.providerSession?.transcriptPath ?? wait.transcriptPath
    }
    if (lead && name === 'UserPromptSubmit') {
      wait.tools.clear()
      wait.turnKey = `${paneKey}:${now}`
    } else if (lead && name === 'PreToolUse') {
      wait.tools.add(event.toolUseId ?? '')
    } else if (lead && TOOL_ENDS.has(name)) {
      if (event.toolUseId === undefined) {
        wait.tools.clear()
      } else {
        wait.tools.delete(event.toolUseId)
      }
    } else if (lead && name === 'PostToolBatch') {
      wait.tools.clear()
      this.batchingPanes.add(paneKey)
    }
    holdSleepWatchForTools(wait)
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
        // A tool begun before the restart sent its PreToolUse to the old server: the screen decides.
        const wait = this.startModelWait(paneKey, now)
        wait.tools.add('')
        holdSleepWatchForTools(wait)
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
    endPaneModelWait(this.modelWaits.get(toPaneKey))
    wait.paneKey = toPaneKey
    this.modelWaits.set(toPaneKey, wait)
    this.modelWaitTimers.move(from, toPaneKey)
    // A wait whose timer already fired (its screen look still running) needs one at its new key.
    this.modelWaitTimers.deferUnlessPending(
      toPaneKey,
      wait.since + TERMINAL_MODEL_WAIT_MS - Date.now(),
      (key, lateMs) => {
        void this.modelWaitElapsed(key, lateMs)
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
    this.modelWaits.forEach(endPaneModelWait)
    this.modelWaits.clear()
    this.modelWaitTimers.clear()
    this.batchingPanes.clear()
  }

  /** One timer per pane: a hook only moves `since`, and the timer finds the rest when it runs. */
  private startModelWait(paneKey: string, now: number): PaneModelWait {
    const wait = this.modelWaits.get(paneKey) ?? newPaneModelWait(paneKey, now)
    this.modelWaits.set(paneKey, wait)
    this.modelWaitTimers.deferUnlessPending(paneKey, TERMINAL_MODEL_WAIT_MS, (key, lateMs) => {
      void this.modelWaitElapsed(key, lateMs)
    })
    return wait
  }

  private endModelWait(paneKey: string): void {
    endPaneModelWait(this.modelWaits.get(paneKey))
    this.modelWaits.delete(paneKey)
    this.modelWaitTimers.cancel(paneKey)
  }

  private async modelWaitElapsed(paneKey: string, lateMs = 0): Promise<void> {
    const wait = this.modelWaits.get(paneKey)
    if (!wait) {
      return
    }
    const rearm = (delayMs: number) =>
      this.modelWaitTimers.deferUnlessPending(paneKey, delayMs, (key, late) => {
        void this.modelWaitElapsed(key, late)
      })
    const limit = wait.tools.size > 0 ? WORKER_QUIET_TOOL_WAIT_MS : TERMINAL_MODEL_WAIT_MS
    // A tool's quiet stretch does not count host sleep: it starts over from the wake.
    const now = Date.now()
    if (wait.tools.size > 0 && hostSleptSince({ ...wait.quietMark, dueAt: now - lateMs }, now)) {
      clearWaitStall(wait)
      restartQuiet(wait, now)
      rearm(limit)
      return
    }
    const remaining = wait.since + TERMINAL_MODEL_WAIT_MS - Date.now()
    if (remaining > 0) {
      rearm(remaining)
      return
    }
    // Waiting on a person, or at rest: the next hook starts the stopwatch again.
    // A background task keeps the row working (monitoring) after the lead's turn is done.
    const status = this.state.lastStatusByPaneKey.get(paneKey)?.payload
    if (status?.state !== 'working' || status.workingMode === 'monitoring') {
      return this.endModelWait(paneKey)
    }
    const { since, quietFrom } = wait
    // A sleep during the screen looks makes them, and the quiet time, prove nothing.
    const lookMark = markHostSleep(Number.POSITIVE_INFINITY)
    const check = this.terminalPaneLifecycle?.modelWaitElapsed
    const releaseLookWatch = check && holdHostSleepWatch()
    const keep = check
      ? await check(paneKey, {
          since,
          quietFrom,
          turnKey: wait.turnKey,
          toolMaybeOpen: wait.tools.size > 0,
          quietReported: wait.quietReportedFrom === quietFrom,
          onQuietReported: () => {
            if (this.modelWaits.get(paneKey) === wait && wait.quietFrom === quietFrom) {
              wait.quietReportedFrom = quietFrom
            }
          },
          stillWaiting: () =>
            this.modelWaits.get(wait.paneKey) === wait &&
            wait.since === since &&
            !hostSleptSince(lookMark),
          toolSeenRunning: () => {
            clearWaitStall(wait)
            restartStretch(wait, Date.now())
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
        })
          .catch(() => false)
          .finally(releaseLookWatch)
      : false
    if (this.modelWaits.get(paneKey) !== wait) {
      return
    }
    if (wait.tools.size > 0 && wait.quietFrom === quietFrom && hostSleptSince(lookMark)) {
      clearWaitStall(wait)
      restartQuiet(wait, Date.now())
      rearm(WORKER_QUIET_TOOL_WAIT_MS)
      return
    }
    // No worker on the pane: nothing to tell anyone until its next hook.
    if (keep) {
      const next = (wait.tools.size > 0 ? wait.quietFrom : wait.since) + limit - Date.now()
      rearm(next > 0 ? next : limit)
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
