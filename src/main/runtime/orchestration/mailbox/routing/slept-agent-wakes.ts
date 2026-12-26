import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type {
  RuntimeTerminalWait,
  RuntimeTerminalWaitCondition
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { TerminalIdentitySource } from '../../../terminal/identity/terminal-identity-source'
import type { RuntimePtyWorktreeRecord } from '../../../terminal/records/runtime-terminal-state-records'
import { mailWakeObligation, type SleptMailRecord } from './mail-wake-obligation'
import type { SleptAgentPanes } from './slept-agent-panes'
import { joinWithin } from './slept-agent-wake-join'
import { SleptAgentWaits } from './slept-agent-waits'
import type { SleptPaneResumer } from './slept-pane-resume'

// Covers a cold agent resume; a caller's own deadline overrides it.
const SLEPT_AGENT_WAKE_TIMEOUT_MS = 120_000
const SLEPT_PANE_CLOSED = 'slept_pane_closed'

type TerminalWaitOptions = {
  condition?: RuntimeTerminalWaitCondition
  timeoutMs?: number
  signal?: AbortSignal
}

export type SleptAgentWakesHost = {
  readonly identity: TerminalIdentitySource
  readonly agents: Pick<SleptAgentPanes, 'paneForHandle' | 'wokenPtyId' | 'paneState'>
  readonly resumer: SleptPaneResumer
  sleepRecordOf(paneKey: string): SleptMailRecord | null
  ptyOfPane(paneKey: string): RuntimePtyWorktreeRecord | null
  queueWorkspaceCommand(
    workspace: string,
    command: { kind: 'wake'; run: () => Promise<boolean> }
  ): Promise<boolean>
  waitForTerminal(handle: string, options: TerminalWaitOptions): Promise<RuntimeTerminalWait>
  readonly terminalWait: {
    wait(handle: string, options: TerminalWaitOptions): Promise<RuntimeTerminalWait>
  }
}

/** An Agent-slept pane answers orchestration as an idle agent: terminal acts wake it in place. */
export class SleptAgentWakes {
  /** One wake per slept handle, held until its agent is idle, so every act arriving meanwhile joins it. */
  private readonly wakes = new Map<string, { agent: TuiAgent | null; woken: Promise<void> }>()

  /** Explicit wakes in progress per pane, so pane membership is a lookup. */
  private readonly wakesByPane = new Map<string, number>()

  /** Pending wake waits by handle, so an identity write re-checks only the waits on what it touched. */
  private readonly waits: SleptAgentWaits

  constructor(private readonly host: SleptAgentWakesHost) {
    this.waits = new SleptAgentWaits(() => host.identity.handleTouches)
  }

  /** A terminal act on a slept agent resumes it in place, once however many acts arrive, and settles
   *  when the agent is idle under the same handle. Null when the handle is neither slept nor waking. */
  wake(
    handle: string,
    bounds: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<string> | null {
    let wake = this.wakes.get(handle)
    if (!wake) {
      const pane = this.host.agents.paneForHandle(handle)
      if (!pane) {
        return null
      }
      if (bounds.signal?.aborted) {
        return Promise.reject(bounds.signal.reason ?? new Error('request_aborted'))
      }
      const agent = this.host.sleepRecordOf(pane.paneKey)?.agent ?? null
      const woken = this.wakePane(handle, pane).finally(() => {
        this.wakes.delete(handle)
        const count = (this.wakesByPane.get(pane.paneKey) ?? 1) - 1
        if (count > 0) {
          this.wakesByPane.set(pane.paneKey, count)
        } else {
          this.wakesByPane.delete(pane.paneKey)
        }
      })
      wake = { agent, woken }
      this.wakes.set(handle, wake)
      this.wakesByPane.set(pane.paneKey, (this.wakesByPane.get(pane.paneKey) ?? 0) + 1)
    }
    return joinWithin(wake.woken, bounds).then(() => handle)
  }

  /** The agent a wake in progress resumes under this handle. */
  agentOf(handle: string): TuiAgent | null {
    return this.wakes.get(handle)?.agent ?? null
  }

  /** A pane this runtime is waking keeps the resume custody its window stamped until the agent is idle. */
  holds(paneKey: string): boolean {
    return this.wakesByPane.has(paneKey)
  }

  /** A slept agent waits as an idle one: idle now, and no exit until a woken process exits. */
  wait(
    handle: string,
    options: {
      condition?: RuntimeTerminalWaitCondition
      timeoutMs?: number
      signal?: AbortSignal
    } = {}
  ): Promise<RuntimeTerminalWait> | null {
    const pane = this.host.agents.paneForHandle(handle)
    if (!pane) {
      return null
    }
    const condition = options.condition ?? 'exit'
    if (condition === 'tui-idle') {
      return Promise.resolve({
        handle,
        condition,
        satisfied: true,
        status: 'running',
        exitCode: null
      })
    }
    const deadline =
      options.timeoutMs && options.timeoutMs > 0 ? Date.now() + options.timeoutMs : Infinity
    return this.awaitWoken(handle, pane.paneKey, deadline, options.signal).then(
      () =>
        this.host.waitForTerminal(handle, {
          ...options,
          ...(deadline === Infinity ? {} : { timeoutMs: Math.max(1, deadline - Date.now()) })
        }),
      (error: unknown) => {
        // Closing a slept pane ends its agent, as closing an idle one does.
        if (error instanceof Error && error.message === SLEPT_PANE_CLOSED) {
          return { handle, condition, satisfied: true, status: 'exited' as const, exitCode: null }
        }
        throw error
      }
    )
  }

  recordChanged(paneKey: string): void {
    const leafId = parsePaneKey(paneKey)?.leafId
    if (leafId) {
      this.waits.leafChanged(leafId)
    }
  }

  /** A reload's writes leave its slept waits untouched, so they re-check once its graph is ready. */
  graphSettled(wasReady: boolean, isReady: boolean): void {
    if (!wasReady && isReady && this.waits.size > 0) {
      queueMicrotask(() => this.waits.recheck('all'))
    }
  }

  private async wakePane(
    handle: string,
    pane: { paneKey: string; worktreeId: string }
  ): Promise<void> {
    const deadline = Date.now() + SLEPT_AGENT_WAKE_TIMEOUT_MS
    await this.requestResume(pane)
    try {
      await this.awaitWoken(handle, pane.paneKey, deadline)
    } catch (error) {
      throw error instanceof Error && error.message === SLEPT_PANE_CLOSED
        ? new Error('terminal_handle_stale')
        : error
    }
    // The wait controller directly: the main-owned starter would route back into this wake.
    const ready = await this.host.terminalWait.wait(handle, {
      condition: 'tui-idle',
      timeoutMs: Math.max(1, deadline - Date.now())
    })
    // Input written into a dialog the resume raised would answer it, not reach the agent.
    if (!ready.satisfied) {
      throw new Error('agent_wake_failed')
    }
  }

  private async requestResume(pane: { paneKey: string; worktreeId: string }): Promise<void> {
    // A mail wake already holds this pane's resume; joining it never starts a second process.
    if (mailWakeObligation(this.host.sleepRecordOf(pane.paneKey)) === 'retained') {
      return
    }
    const woke = await this.host.queueWorkspaceCommand(`id:${pane.worktreeId}`, {
      kind: 'wake',
      run: async () =>
        this.host.ptyOfPane(pane.paneKey)?.connected === true ||
        (await this.host.resumer.resume(pane.worktreeId, pane.paneKey))
    })
    if (!woke) {
      throw new Error('agent_wake_failed')
    }
  }

  /** Resolves once the handle names a connected process again: graph sync binds it after the spawn. */
  private awaitWoken(
    handle: string,
    paneKey: string,
    deadline: number,
    signal?: AbortSignal
  ): Promise<void> {
    const leafId = parsePaneKey(paneKey)?.leafId ?? null
    return new Promise((resolve, reject) => {
      const settle = (error?: unknown): void => {
        this.waits.remove(handle, leafId, check)
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        if (error === undefined) {
          resolve()
        } else {
          reject(error)
        }
      }
      const check = (): void => {
        if (this.host.agents.wokenPtyId(handle)) {
          settle()
        } else {
          const pane = this.host.agents.paneState(handle, leafId, paneKey)
          if (pane !== 'open') {
            settle(new Error(pane === 'closed' ? SLEPT_PANE_CLOSED : 'terminal_handle_stale'))
          }
        }
      }
      const onAbort = (): void => settle(signal?.reason ?? new Error('request_aborted'))
      const timer =
        deadline === Infinity
          ? undefined
          : setTimeout(() => settle(new Error('timeout')), Math.max(0, deadline - Date.now()))
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waits.add(handle, leafId, check)
      check()
    })
  }
}
