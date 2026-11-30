import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { PaneTimers } from './program-status/pane-timers'
import type { TranscriptNativeWatcher } from '../../../shared/agent-hook-listener/transcripts/transcript-native-watcher'
import { watchTranscriptOnce } from './model-wait-transcript-watch'
import { AgentHookServerIngestNormalization } from './server-ingest-normalization'
import type { NormalizedLocalHook } from './server-types'
import { isValidPaneKey, paneCacheKeyMatchesTab } from './server-status-identity'

/** Model time, the stopwatch Claude's and Codex's hooks can keep: a turn is open, no lead tool runs,
 *  no one is asked. */
export type TerminalModelWait = {
  agent: ModelWaitAgent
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
  /** Codex's reply area a few seconds after the stretch's hook; absent until then, or after a restart. */
  startScreen?: string
  /** The reply area moved since `startScreen` (a reply streamed, when `output`), or this is the
   *  first readable one: it becomes `startScreen` and the stopwatch starts again from now. */
  outputSeen: (screen: string, output: boolean) => void
  /** When a reply was last seen on screen: a tool that returned before it is no stall. */
  outputSeenAt?: number
  /** Nothing to tell, and nothing new without a change to the transcript: no timer until one comes. */
  suspendUntilTranscriptChanges: () => void
  /** The lead agent's transcript, as its last hook named it. */
  transcriptPath?: string
  /** What this stretch's transcript read found (undefined before one): a repeat look needs no read,
   *  and its notice keeps the same key. */
  toolReturn: () => TranscriptToolReturn | undefined
  setToolReturn: (read: TranscriptToolReturn) => void
}

/** `stamp`: the transcript's size and change time when read, so an unchanged one isn't read again. */
export type TranscriptToolReturn = { at: number | null; stamp?: string }

type ModelWaitAgent = 'claude' | 'codex'

export const TERMINAL_MODEL_WAIT_MS = 10 * 60_000

type PaneModelWait = {
  /** Where the wait lives now: a pane move rekeys it. */
  paneKey: string
  agent: ModelWaitAgent
  tools: Set<string>
  since: number
  turnKey: string
  /** The lead's Claude session: a nested `claude -p` in its Bash tool shares the pane key. */
  session?: string
  transcriptPath?: string
  /** The stretch (its `since`) whose transcript was read, and what the read found. */
  transcriptRead?: { since: number; read: TranscriptToolReturn }
  startScreen?: string
  outputSeenAt?: number
  suspend?: boolean
  watcher?: TranscriptNativeWatcher
}

// Codex draws a finished tool's output right after its hook; the reply area is read after that.
const START_SCREEN_DELAY_MS = 5_000
const SUSPENDED_CHECK_MS = 30 * 60_000

// Interrupt: the only hook an Esc-cancelled Codex turn fires.
const TURN_ENDS = new Set(['Stop', 'StopFailure', 'SessionEnd', 'Interrupt'])
const TOOL_ENDS = new Set(['PostToolUse', 'PostToolUseFailure'])

/** Terminal Claude's and Codex's model time, from their own hooks: every hook restarts one pane
 *  timer. When it runs out while the pane's row is working and no lead tool is open, the terminal
 *  lifecycle reads the screen or transcript, since neither fires a hook while a reply streams. */
export abstract class AgentHookServerModelWait extends AgentHookServerIngestNormalization {
  private readonly modelWaits = new Map<string, PaneModelWait>()
  private readonly modelWaitTimers = new PaneTimers()
  /** Codex panes' start-of-stretch screen reads: a reply streams with no hook, and no rollout row. */
  private readonly startScreenTimers = new PaneTimers()
  /** Panes whose Claude has sent PostToolBatch: an open tool there is tool time, in every turn. */
  private readonly batchingPanes = new Set<string>()

  protected override normalizeLocalHookPayload(
    source: AgentHookSource,
    body: unknown,
    isReplay = false
  ): NormalizedLocalHook {
    const normalized = super.normalizeLocalHookPayload(source, body, isReplay)
    const { event } = normalized
    if ((source !== 'claude' && source !== 'codex') || !event?.hookEventName) {
      return normalized
    }
    const name = event.hookEventName
    // Only a hook the pane's status took: a nested CLI's refused Stop must not end the lead's turn.
    // A replay after a restart counts too: a request stalled across it sends no hook of its own.
    return {
      ...normalized,
      onAccepted: () => {
        normalized.onAccepted?.()
        this.observeModelWaitHook(source, event, name)
      }
    }
  }

  private observeModelWaitHook(
    agent: ModelWaitAgent,
    event: AgentHookEventPayload,
    name: string
  ): void {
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
    const wait = this.startModelWait(paneKey, now, agent)
    wait.since = now
    if (agent === 'codex' && lead) {
      this.readStartScreen(paneKey, wait)
    }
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
  }

  /** A Claude turn restored working after a restart: a request stalled across it sends no hook. */
  protected override hydrateLastStatusFromDisk(): void {
    super.hydrateLastStatusFromDisk()
    const now = Date.now()
    for (const [paneKey, row] of this.state.lastStatusByPaneKey) {
      if (row.connectionId !== null || row.payload.state !== 'working') {
        continue
      }
      if (row.payload.agentType === 'claude') {
        // A tool begun before the restart sent its PreToolUse to the old server: the screen decides.
        this.startModelWait(paneKey, now, 'claude').tools.add('')
      } else if (row.payload.agentType === 'codex' && row.providerSession?.transcriptPath) {
        // Codex's rollout decides: a tool still open there is no stall.
        const wait = this.startModelWait(paneKey, now, 'codex')
        wait.transcriptPath = row.providerSession.transcriptPath
        this.readStartScreen(paneKey, wait)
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
    // The destination's own wait, if any, is replaced: its watch goes with it.
    this.modelWaits.get(toPaneKey)?.watcher?.dispose()
    this.modelWaits.set(toPaneKey, wait)
    wait.paneKey = toPaneKey
    this.modelWaitTimers.move(from, toPaneKey)
    this.startScreenTimers.move(from, toPaneKey)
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

  protected clearModelWaits(): void {
    for (const wait of this.modelWaits.values()) {
      wait.watcher?.dispose()
    }
    this.modelWaits.clear()
    this.modelWaitTimers.clear()
    this.startScreenTimers.clear()
    this.batchingPanes.clear()
  }

  /** One timer per pane: a hook only moves `since`, and the timer finds the rest when it runs. */
  private startModelWait(paneKey: string, now: number, agent: ModelWaitAgent): PaneModelWait {
    const wait = this.modelWaits.get(paneKey) ?? {
      paneKey,
      agent,
      tools: new Set<string>(),
      since: now,
      turnKey: `${paneKey}:${now}`
    }
    this.modelWaits.set(paneKey, wait)
    // A hook is the news a suspended wait waited for: back to its timer.
    wait.watcher?.dispose()
    wait.watcher = undefined
    this.modelWaitTimers.deferUnlessPending(paneKey, TERMINAL_MODEL_WAIT_MS, (key) => {
      void this.modelWaitElapsed(key)
    })
    return wait
  }

  /** The stretch's Codex reply area, a few seconds after its hook drew the tool's end. */
  private readStartScreen(paneKey: string, wait: PaneModelWait): void {
    const { since } = wait
    wait.startScreen = undefined
    this.startScreenTimers.defer(paneKey, START_SCREEN_DELAY_MS, (key) => {
      if (this.modelWaits.get(key) === wait && wait.since === since) {
        wait.startScreen = this.terminalPaneLifecycle?.modelWaitScreen?.(key)
      }
    })
  }

  /** One native watch on the transcript instead of a timer; a change brings the timer back, set for
   *  when that change could be ten quiet minutes old. False where the watch can't bind (remote). */
  private suspendModelWait(wait: PaneModelWait): boolean {
    if (!wait.watcher && wait.transcriptPath) {
      const stamp = wait.transcriptRead?.read.stamp
      const watcher = watchTranscriptOnce(wait.transcriptPath, stamp, () => {
        if (wait.watcher !== watcher) {
          return
        }
        wait.watcher = undefined
        // Replaces the sparse check: ten minutes from the change is when it could be quiet enough.
        if (this.modelWaits.get(wait.paneKey) === wait) {
          this.modelWaitTimers.defer(wait.paneKey, TERMINAL_MODEL_WAIT_MS, (k) => {
            void this.modelWaitElapsed(k)
          })
        }
      })
      wait.watcher = watcher ?? undefined
    }
    // A sparse check while it sleeps: a pane that closed or crashed with no hook still ends.
    if (wait.watcher && this.modelWaits.get(wait.paneKey) === wait) {
      this.modelWaitTimers.deferUnlessPending(wait.paneKey, SUSPENDED_CHECK_MS, (k) => {
        void this.modelWaitElapsed(k)
      })
    }
    return wait.watcher !== undefined
  }

  private endModelWait(paneKey: string): void {
    this.modelWaits.get(paneKey)?.watcher?.dispose()
    this.modelWaits.delete(paneKey)
    this.modelWaitTimers.cancel(paneKey)
    this.startScreenTimers.cancel(paneKey)
  }

  private async modelWaitElapsed(paneKey: string): Promise<void> {
    const wait = this.modelWaits.get(paneKey)
    if (!wait) {
      return
    }
    const rearm = (delayMs: number) =>
      this.modelWaitTimers.deferUnlessPending(paneKey, delayMs, (key) => {
        void this.modelWaitElapsed(key)
      })
    const remaining = wait.since + TERMINAL_MODEL_WAIT_MS - Date.now()
    if (remaining > 0) {
      rearm(remaining)
      return
    }
    // Waiting on a person, or at rest: the next hook starts the stopwatch again.
    // A background task keeps the row working (monitoring) after the lead's turn is done.
    const status = this.state.lastStatusByPaneKey.get(paneKey)?.payload
    if (status?.state !== 'working' || status.workingMode === 'monitoring') {
      this.endModelWait(paneKey)
      return
    }
    // Codex's PostToolUse comes only for a call that succeeded: its rollout says what is open.
    if (wait.tools.size > 0 && this.batchingPanes.has(paneKey)) {
      rearm(TERMINAL_MODEL_WAIT_MS)
      return
    }
    const { since } = wait
    const check = this.terminalPaneLifecycle?.modelWaitElapsed
    const keep = check
      ? await check(paneKey, {
          agent: wait.agent,
          since,
          turnKey: wait.turnKey,
          toolMaybeOpen: wait.tools.size > 0,
          stillWaiting: () => this.modelWaits.get(paneKey) === wait && wait.since === since,
          toolSeenRunning: () => {
            wait.since = Date.now()
          },
          ...(wait.startScreen !== undefined ? { startScreen: wait.startScreen } : {}),
          outputSeen: (screen, output) => {
            wait.since = Date.now()
            wait.outputSeenAt = output ? wait.since : wait.outputSeenAt
            wait.startScreen = screen
          },
          ...(wait.outputSeenAt !== undefined ? { outputSeenAt: wait.outputSeenAt } : {}),
          suspendUntilTranscriptChanges: () => {
            wait.suspend = true
          },
          ...(wait.transcriptPath ? { transcriptPath: wait.transcriptPath } : {}),
          toolReturn: () =>
            wait.transcriptRead?.since === since ? wait.transcriptRead.read : undefined,
          setToolReturn: (read) => {
            wait.transcriptRead = { since, read }
          }
        }).catch(() => false)
      : false
    if (this.modelWaits.get(paneKey) !== wait) {
      return
    }
    const suspend = wait.suspend === true
    wait.suspend = false
    // No worker on the pane: nothing to tell anyone until its next hook.
    if (!keep) {
      this.endModelWait(paneKey)
    } else if (!suspend || !this.suspendModelWait(wait)) {
      rearm(TERMINAL_MODEL_WAIT_MS)
    }
  }

  private fromNestedSession(paneKey: string, event: AgentHookEventPayload): boolean {
    const known = this.modelWaits.get(paneKey)
    const session = event.providerSession?.id
    return Boolean(known?.session && session && session !== known.session && known.tools.size > 0)
  }
}
