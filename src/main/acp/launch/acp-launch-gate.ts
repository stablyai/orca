// Fence chat starts during host account/runtime changes to prevent stale writes or deleted-file use.

import '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { ProviderAcquisitionConnection } from '../../provider-process/provider-acquisition-starts'
import {
  agentSessionAccountHomePath,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

/** The same account home shares a startup window; another home never waits on it. */
export function acpSpawnWindowKey(home: AgentSessionAccountHome): string {
  return agentSessionAccountHomePath(home) ?? JSON.stringify(home)
}

export class AcpLaunchGate {
  private operating = false
  private readonly starts = new Map<AbortController, Promise<void>>()
  private readonly spawnWindows = new Map<string, Promise<void>>()
  private readonly retained = new Set<ProviderAcquisitionConnection>()
  private readonly refusal: string

  constructor(
    private readonly label: string,
    /** Sees every process started here, as it starts. */
    private readonly onRetain?: (connection: ProviderAcquisitionConnection) => void
  ) {
    this.refusal = `${label}'s setup is changing on this host. Try again after it finishes.`
  }

  /** Refuses starts during an operation and aborts existing starts when one begins. */
  enter(signal: AbortSignal | undefined): { signal: AbortSignal; leave: () => void } {
    if (this.operating) {
      throw new AgentSessionPreSpawnError(new Error(this.refusal), {
        reason: 'accountSwitchInProgress'
      })
    }
    const controller = new AbortController()
    const left = Promise.withResolvers<void>()
    this.starts.set(controller, left.promise)
    return {
      signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
      leave: () => {
        this.starts.delete(controller)
        left.resolve()
      }
    }
  }

  /**
   * Holds one account's startup window: the next spawn on the same key waits until this start
   * reaches `session/new`, or fails. Live sessions release it before they run.
   */
  async enterSpawnWindow(key: string, signal?: AbortSignal): Promise<() => void> {
    const previous = this.spawnWindows.get(key) ?? Promise.resolve()
    const mine = Promise.withResolvers<void>()
    const queued = previous.then(() => mine.promise)
    this.spawnWindows.set(key, queued)
    let held = false
    let released = false
    const release = (): void => {
      if (released) {
        return
      }
      released = true
      mine.resolve()
      if (held && this.spawnWindows.get(key) === queued) {
        this.spawnWindows.delete(key)
      }
    }
    if (signal?.aborted) {
      release()
      signal.throwIfAborted()
    }
    // Aborting a queued or held start must free the next spawn instead of leaving it waiting.
    const stopped = Promise.withResolvers<'aborted'>()
    const onAbort = (): void => {
      release()
      stopped.resolve('aborted')
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const turn = await Promise.race([previous.then(() => 'turn' as const), stopped.promise])
      if (turn === 'aborted') {
        throw signal?.reason ?? new Error('aborted')
      }
      signal?.throwIfAborted()
      held = true
      return () => {
        signal?.removeEventListener('abort', onAbort)
        release()
      }
    } catch (error) {
      signal?.removeEventListener('abort', onAbort)
      release()
      throw error
    }
  }

  /** Retain spawned children even after acquisition finishes, before their chats are loaded. */
  retain(connection: ProviderAcquisitionConnection): void {
    this.onRetain?.(connection)
    this.retained.add(connection)
    connection.onExit(() => this.retained.delete(connection))
  }

  /** Stop starts, live chats and retained root processes before running setup changes. */
  async run<T>(stopLive: () => Promise<void>, work: () => Promise<T>): Promise<T> {
    if (this.operating) {
      throw new Error(this.refusal)
    }
    this.operating = true
    try {
      const starts = [...this.starts]
      starts.forEach(([controller]) => controller.abort())
      await Promise.all(starts.map(([, left]) => left))
      await stopLive()
      await this.stopRetained()
      return await work()
    } finally {
      this.operating = false
    }
  }

  private async stopRetained(): Promise<void> {
    const owners = [...this.retained]
    const closes = await Promise.allSettled(owners.map((owner) => owner.close()))
    closes.forEach((close, index) => {
      const result = close.status === 'fulfilled' ? close.value : false
      if (typeof result === 'boolean' ? result : result.root === 'exited') {
        this.retained.delete(owners[index])
      }
    })
    if (this.retained.size > 0) {
      throw new Error(`${this.label} could not be stopped on this host. Try again.`)
    }
  }
}
