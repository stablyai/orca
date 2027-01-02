import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import type { IncomingAgentHookEvent } from '../ingest/incoming-hook-event'
import type { NormalizedLocalHook } from '../ingest/normalized-local-hook'
import { paneCacheKeyMatchesTab } from '../panes/pane-cache-keys'
import { PaneTimers } from '../program-status/pane-timers'

type ModelWaitHookEvent = Pick<
  AgentHookEventPayload | IncomingAgentHookEvent,
  'paneKey' | 'toolAgentId' | 'toolUseId' | 'providerSession' | 'connectionId'
>

/** Model time, the stopwatch Claude's hooks can keep: a turn is open, no lead tool runs, no one is asked. */
export type TerminalModelWait = {
  /** The pane's last hook: the stopwatch's start. */
  since: number
  /** What the limit counts from: that hook, or the computer's wake after it. */
  countsFrom: number
  turnKey: string
  /** A lead tool looks open, but this Claude never sent PostToolBatch, which closes tools whose
   *  PostToolUse never came (older Claude, or one long run): only the screen can say it still runs. */
  toolMaybeOpen: boolean
  /** False once a hook moved the stopwatch, or the turn ended, after this look began. */
  stillWaiting: () => boolean
  /** The screen shows a tool running: model time can only start after it. */
  toolSeenRunning: () => void
  /** The lead Claude's transcript, as its last hook named it; absent when a relay carried that hook. */
  transcriptPath?: string
  /** True once per stretch: a repeat look's notice is already in mail, so it needs no read. */
  firstTranscriptLook: () => boolean
  /** Registers a disposer called when this stretch ends or its pane is torn down. */
  onCleared?: (clear: () => void) => void
}

const TERMINAL_MODEL_WAIT_MS = 10 * 60_000
/** A timer this late means the computer slept, and the agent with it. */
const SLEPT_TIMER_LATE_MS = 60_000

type PaneModelWait = {
  paneKey: string
  tools: Set<string>
  since: number
  /** When the computer last woke: a spooled hook may be older, so `since` stays the last hook's time. */
  wokeAt?: number
  turnKey: string
  /** The lead's Claude session: a nested `claude -p` in its Bash tool shares the pane key. */
  session?: string
  transcriptPath?: string
  /** The stretch (its `since`) whose transcript was read. */
  transcriptReadSince?: number
  /** Disposer for this pane's recorded model-wait stall entry, if any. */
  clearStall?: () => void
  /** Synthetic wait seeded at startup before pre-restart spooled events arrive. */
  hydrated?: true
}

const countsFrom = (wait: PaneModelWait): number => Math.max(wait.since, wait.wokeAt ?? 0)

const TURN_ENDS = new Set(['Stop', 'StopFailure', 'SessionEnd'])
const TOOL_ENDS = new Set(['PostToolUse', 'PostToolUseFailure'])

/** Terminal Claude's model time, from its own hooks: every hook restarts one pane timer. When it
 *  runs out while the pane's row is working and no lead tool is open, the terminal lifecycle reads
 *  the screen, since Claude fires no hook while a reply streams. */
export class TerminalModelWaits {
  private readonly waits = new Map<string, PaneModelWait>()
  private readonly timers = new PaneTimers()
  /** Panes whose Claude has sent PostToolBatch: an open tool there is tool time, in every turn. */
  private readonly batchingPanes = new Set<string>()

  constructor(
    private readonly rows: HookListenerState['lastStatusByPaneKey'],
    private readonly host: {
      resolvePaneKey: (paneKey: string) => string
      /** Reads the pane's screen; true keeps the stopwatch running. */
      screenCheck: () =>
        | ((paneKey: string, wait: TerminalModelWait) => Promise<boolean>)
        | undefined
    }
  ) {}

  /** Watches a local hook from the moment the pane's status takes it. */
  followLocalHook(source: AgentHookSource, normalized: NormalizedLocalHook): NormalizedLocalHook {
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
        this.observeHook(event, name)
      }
    }
  }

  observeRemoteHook(
    event: ModelWaitHookEvent & {
      source?: AgentHookSource
      hookEventName?: string
      isReplay?: boolean
      spooledAgeMs?: number
    }
  ): void {
    if (event.source !== 'claude' || !event.hookEventName) {
      return
    }
    const paneKey = this.host.resolvePaneKey(event.paneKey)
    if (event.spooledAgeMs !== undefined) {
      const at = Math.max(0, Date.now() - event.spooledAgeMs)
      const existing = this.waits.get(paneKey)
      if (existing && !existing.hydrated && at < existing.since) {
        return
      }
      this.observeHook(event, event.hookEventName, at, true)
      return
    }
    // A cached replay after relay reconnect must not clear an active stall or reset `since`.
    if (event.isReplay === true && !TURN_ENDS.has(event.hookEventName) && this.waits.has(paneKey)) {
      return
    }
    this.observeHook(event, event.hookEventName)
  }

  private observeHook(
    event: ModelWaitHookEvent,
    name: string,
    at = Date.now(),
    rescheduleTimer = false
  ): void {
    const paneKey = this.host.resolvePaneKey(event.paneKey)
    const lead = event.toolAgentId === undefined
    // A nested Claude run by the lead's open tool is that tool's work, not the lead's turn.
    if (this.fromNestedSession(paneKey, event)) {
      return
    }
    if (lead && TURN_ENDS.has(name)) {
      this.end(paneKey)
      if (name === 'SessionEnd') {
        this.batchingPanes.delete(paneKey)
      }
      return
    }
    const session = event.providerSession?.id
    // A subagent's or background task's hook after the turn ended opens no model time.
    if (!lead && !this.waits.has(paneKey)) {
      return
    }
    const wait = this.start(paneKey, at, rescheduleTimer)
    clearWaitStall(wait)
    delete wait.hydrated
    wait.since = at
    wait.session = session ?? wait.session
    if (lead) {
      // A relayed hook names a file in its own host or distro, which a local read could mistake.
      wait.transcriptPath =
        event.connectionId === null
          ? (event.providerSession?.transcriptPath ?? wait.transcriptPath)
          : undefined
    }
    if (lead && name === 'UserPromptSubmit') {
      wait.tools.clear()
      wait.turnKey = `${paneKey}:${at}`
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
  }

  /** A Claude turn restored working after a restart: a request stalled across it sends no hook. */
  resumeRestoredTurns(): void {
    const now = Date.now()
    for (const [paneKey, row] of this.rows) {
      if (
        (row.connectionId === null || row.connectionId.startsWith('wsl:')) &&
        row.payload.agentType === 'claude' &&
        row.payload.state === 'working'
      ) {
        // A tool begun before the restart sent its PreToolUse to the old server: the screen decides.
        const wait = this.start(paneKey, now)
        wait.tools.add('')
        wait.hydrated = true
      }
    }
  }

  movePane(from: string, toPaneKey: string): void {
    if (this.batchingPanes.delete(from)) {
      this.batchingPanes.add(toPaneKey)
    }
    const wait = this.waits.get(from)
    if (!wait) {
      return
    }
    this.waits.delete(from)
    clearWaitStall(this.waits.get(toPaneKey))
    wait.paneKey = toPaneKey
    this.waits.set(toPaneKey, wait)
    this.timers.move(from, toPaneKey)
    // A wait whose timer already fired (its screen look still running) needs one at its new key.
    this.lookIn(toPaneKey, countsFrom(wait) + TERMINAL_MODEL_WAIT_MS - Date.now())
  }

  // A pane's row cleared mid-turn (a tmux republish) keeps its wait; its timer drops one at rest.
  dropTab(tabId: string): void {
    for (const paneKey of [...this.waits.keys(), ...this.batchingPanes]) {
      if (paneCacheKeyMatchesTab(paneKey, tabId)) {
        this.end(paneKey)
        this.batchingPanes.delete(paneKey)
      }
    }
  }

  dropPane(paneKey: string): void {
    this.end(paneKey)
    this.batchingPanes.delete(paneKey)
  }

  clear(): void {
    this.waits.forEach(clearWaitStall)
    this.waits.clear()
    this.timers.clear()
    this.batchingPanes.clear()
  }

  /** One timer per pane: a hook only moves `since`, and the timer finds the rest when it runs. */
  private start(paneKey: string, at: number, reschedule = false): PaneModelWait {
    const wait = this.waits.get(paneKey) ?? {
      paneKey,
      tools: new Set<string>(),
      since: at,
      turnKey: `${paneKey}:${at}`
    }
    this.waits.set(paneKey, wait)
    this.lookIn(paneKey, at + TERMINAL_MODEL_WAIT_MS - Date.now(), reschedule)
    return wait
  }

  private lookIn(paneKey: string, delayMs: number, reschedule = false): void {
    const dueAt = Date.now() + Math.max(0, delayMs)
    const run = (key: string) => {
      void this.elapsed(key, Date.now() - dueAt > SLEPT_TIMER_LATE_MS)
    }
    if (reschedule) {
      this.timers.defer(paneKey, delayMs, run)
    } else {
      this.timers.deferUnlessPending(paneKey, delayMs, run)
    }
  }

  private end(paneKey: string): void {
    clearWaitStall(this.waits.get(paneKey))
    this.waits.delete(paneKey)
    this.timers.cancel(paneKey)
  }

  private async elapsed(paneKey: string, slept: boolean): Promise<void> {
    const wait = this.waits.get(paneKey)
    if (!wait) {
      return
    }
    const rearm = (delayMs: number) => this.lookIn(paneKey, delayMs)
    if (slept) {
      wait.wokeAt = Date.now()
    }
    const remaining = countsFrom(wait) + TERMINAL_MODEL_WAIT_MS - Date.now()
    if (remaining > 0) {
      rearm(remaining)
      return
    }
    // Waiting on a person, or at rest: the next hook starts the stopwatch again.
    // A background task keeps the row working (monitoring) after the lead's turn is done.
    const status = this.rows.get(paneKey)?.payload
    if (status?.state !== 'working' || status.workingMode === 'monitoring') {
      return this.end(paneKey)
    }
    if (wait.tools.size > 0 && this.batchingPanes.has(paneKey)) {
      rearm(TERMINAL_MODEL_WAIT_MS)
      return
    }
    const { since } = wait
    const check = this.host.screenCheck()
    const keep = check
      ? await check(paneKey, {
          since,
          countsFrom: countsFrom(wait),
          turnKey: wait.turnKey,
          toolMaybeOpen: wait.tools.size > 0,
          stillWaiting: () => this.waits.get(wait.paneKey) === wait && wait.since === since,
          toolSeenRunning: () => {
            clearWaitStall(wait)
            wait.since = Date.now()
          },
          ...(wait.transcriptPath ? { transcriptPath: wait.transcriptPath } : {}),
          firstTranscriptLook: () => {
            const first = wait.transcriptReadSince !== wait.since
            wait.transcriptReadSince = wait.since
            return first
          },
          onCleared: (clear) => {
            if (this.waits.get(wait.paneKey) !== wait || wait.since !== since) {
              clear()
              return
            }
            wait.clearStall?.()
            wait.clearStall = clear
          }
        }).catch(() => false)
      : false
    if (this.waits.get(paneKey) !== wait) {
      return
    }
    // No worker on the pane: nothing to tell anyone until its next hook.
    if (keep) {
      rearm(TERMINAL_MODEL_WAIT_MS)
    } else {
      this.end(paneKey)
    }
  }

  private fromNestedSession(paneKey: string, event: ModelWaitHookEvent): boolean {
    const known = this.waits.get(paneKey)
    const session = event.providerSession?.id
    return Boolean(known?.session && session && session !== known.session && known.tools.size > 0)
  }
}

function clearWaitStall(wait: PaneModelWait | undefined): void {
  const clear = wait?.clearStall
  if (clear) {
    wait.clearStall = undefined
    clear()
  }
}
