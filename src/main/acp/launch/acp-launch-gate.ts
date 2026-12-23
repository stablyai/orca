// Fence chat starts during host account/runtime changes to prevent stale writes or deleted-file use.

import { posix, win32 } from 'node:path'
import '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { ProviderAcquisitionConnection } from '../../provider-process/provider-acquisition-starts'
import {
  agentSessionAccountHomePath,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

type SpawnWindowWaiter = {
  grant: () => void
}

/** Account-home key for startup serialization; another home never waits on this one. */
export function acpSpawnWindowKey(
  home: AgentSessionAccountHome | undefined,
  platform: NodeJS.Platform = process.platform
): string {
  if (!home) {
    return ''
  }
  const raw = agentSessionAccountHomePath(home)
  if (raw === null) {
    return JSON.stringify(home)
  }
  const normalized = (platform === 'win32' ? win32.normalize(raw) : posix.normalize(raw)).replace(
    /[\\/]+$/,
    ''
  )
  const key = normalized || raw
  return platform === 'win32' ? key.toLowerCase() : key
}

/** Holds `gate`'s account spawn window across `spawn`; releases on failure unless handed off. */
export async function withAcpSpawnWindow<T>(
  gate: AcpLaunchGate | undefined,
  accountHome: AgentSessionAccountHome | undefined,
  signal: AbortSignal | undefined,
  onPreSpawnAbort: () => void,
  spawn: (release: () => void, handoff: () => () => void) => Promise<T>
): Promise<T> {
  if (!gate) {
    const noop = (): void => {}
    return spawn(noop, () => noop)
  }
  let releaseWindow: (() => void) | undefined
  try {
    releaseWindow = await gate.enterSpawnWindow(acpSpawnWindowKey(accountHome), signal)
  } catch (error) {
    onPreSpawnAbort()
    throw new AgentSessionPreSpawnError(error)
  }
  const release = (): void => {
    const fn = releaseWindow
    releaseWindow = undefined
    fn?.()
  }
  let handedOff = false
  try {
    return await spawn(release, () => {
      handedOff = true
      return release
    })
  } catch (error) {
    if (!handedOff) {
      release()
    }
    throw error
  }
}

export class AcpLaunchGate {
  private operating = false
  private changes = 0
  private readonly starts = new Map<AbortController, Promise<void>>()
  private readonly spawnWindows = new Map<string, SpawnWindowWaiter[]>()
  private readonly retained = new Set<ProviderAcquisitionConnection>()
  private readonly refusal: string

  constructor(
    private readonly label: string,
    /** Sees every process started here, as it starts. */
    private readonly onRetain?: (connection: ProviderAcquisitionConnection) => void,
    /** False for an agent whose sign-in Orca doesn't manage, so its starts never queue. */
    private readonly serializesSpawns = true
  ) {
    this.refusal = `${label}'s setup is changing on this host. Try again after it finishes.`
  }

  /** Counts setup changes begun here, so a result can tell it predates one. */
  get generation(): number {
    return this.changes
  }

  /** A setup change made outside `run`, such as an install publishing over the launched files. */
  noteChange(): void {
    this.changes += 1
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
   * Serializes cold starts on the same account home from spawn until the session opens (or its
   * child exits). Aborting a queued waiter leaves the queue immediately; once held, the caller's
   * cleanup owns release so the next process cannot overlap an exiting one.
   */
  enterSpawnWindow(key: string, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? new Error('aborted'))
    }
    if (!this.serializesSpawns) {
      return Promise.resolve(() => {})
    }
    const waiters = this.spawnWindows.get(key)
    if (!waiters) {
      const queue: SpawnWindowWaiter[] = []
      this.spawnWindows.set(key, queue)
      return Promise.resolve(this.createSpawnWindowRelease(key, queue))
    }
    return new Promise<() => void>((resolve, reject) => {
      let settled = false
      const onAbort = (): void => {
        if (settled) {
          return
        }
        settled = true
        const index = waiters.indexOf(waiter)
        if (index !== -1) {
          waiters.splice(index, 1)
        }
        reject(signal?.reason ?? new Error('aborted'))
      }
      const waiter: SpawnWindowWaiter = {
        grant: () => {
          if (settled) {
            return
          }
          settled = true
          signal?.removeEventListener('abort', onAbort)
          if (signal?.aborted) {
            this.releaseSpawnWindow(key, waiters)
            reject(signal.reason ?? new Error('aborted'))
            return
          }
          resolve(this.createSpawnWindowRelease(key, waiters))
        }
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      waiters.push(waiter)
    })
  }

  private createSpawnWindowRelease(key: string, waiters: SpawnWindowWaiter[]): () => void {
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      this.releaseSpawnWindow(key, waiters)
    }
  }

  private releaseSpawnWindow(key: string, waiters: SpawnWindowWaiter[]): void {
    const next = waiters.shift()
    if (next) {
      next.grant()
      return
    }
    if (this.spawnWindows.get(key) === waiters) {
      this.spawnWindows.delete(key)
    }
  }

  /** Retain spawned children even after acquisition finishes, before their chats are loaded. */
  retain(connection: ProviderAcquisitionConnection): void {
    this.onRetain?.(connection)
    this.retained.add(connection)
    connection.onExit(() => this.retained.delete(connection))
  }

  /** Stop starts, live chats and (unless opted out) retained root processes before setup changes. */
  async run<T>(
    stopLive: () => Promise<void>,
    work: () => Promise<T>,
    options?: { stopRetained?: boolean }
  ): Promise<T> {
    if (this.operating) {
      throw new Error(this.refusal)
    }
    this.operating = true
    this.changes += 1
    try {
      const starts = [...this.starts]
      starts.forEach(([controller]) => controller.abort())
      await Promise.all(starts.map(([, left]) => left))
      await stopLive()
      if (options?.stopRetained !== false) {
        await this.stopRetained()
      }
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
