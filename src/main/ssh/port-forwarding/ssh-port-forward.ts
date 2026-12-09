import type { SshConnection } from '../connection/ssh-connection'
import type { PortForwardEntry } from '../../../shared/remote-runtime/ssh/ssh-types'
import type {
  PortForwardCloseReason,
  PortForwardConnection,
  SshPortForwardProvider,
  StartedPortForward
} from './ssh-port-forward-provider'

// Bound waiting for slow starts; their closed flag cleans up late results. Wait for closes because rebind needs the port.
const TEARDOWN_START_WAIT_MS = 3_000

/** Overtaken starts hold nothing; do not roll back an edit after connection teardown. */
export class PortForwardTornDownError extends Error {
  constructor() {
    super('The connection closed while this port forward was starting.')
    this.name = 'PortForwardTornDownError'
  }
}

/** Track pending starts/closes until settled because either may still hold its port. */
type ForwardInTransit = {
  kind: 'starting' | 'closing'
  connectionId: string
  /** 0 while the OS picks a port for a start. */
  localPort: number
  closed: boolean
  tornDown?: boolean
  settled: Promise<unknown>
}

type SshPortForwardManagerCallbacks = {
  onForwardClosed?: (entry: PortForwardEntry, reason: PortForwardCloseReason) => void
}

/** Owns forwards' listeners for any connection kind; each provider bridges one kind. */
export class SshPortForwardManager<TConnection extends PortForwardConnection = SshConnection> {
  private forwards = new Map<string, StartedPortForward<TConnection>>()
  private pendingCleanup = new Map<string, StartedPortForward<TConnection>>()
  private inTransit = new Set<ForwardInTransit>()
  private nextId = 1
  private providers: SshPortForwardProvider<TConnection>[]
  private callbacks: SshPortForwardManagerCallbacks

  constructor(
    callbacks: SshPortForwardManagerCallbacks,
    providers: SshPortForwardProvider<TConnection>[]
  ) {
    this.callbacks = callbacks
    this.providers = providers
  }

  setCallbacks(callbacks: SshPortForwardManagerCallbacks): void {
    this.callbacks = callbacks
  }

  async addForward(
    connectionId: string,
    conn: TConnection,
    localPort: number,
    remoteHost: string,
    remotePort: number,
    label?: string
  ): Promise<PortForwardEntry> {
    return this.addForwardWithId(
      `pf-${this.nextId++}`,
      connectionId,
      conn,
      localPort,
      remoteHost,
      remotePort,
      label
    )
  }

  private async addForwardWithId(
    id: string,
    connectionId: string,
    conn: TConnection,
    localPort: number,
    remoteHost: string,
    remotePort: number,
    label?: string
  ): Promise<PortForwardEntry> {
    // Reject connections selected before teardown so late adds/edits cannot outlive disposal.
    if (conn.isDisposed()) {
      throw new PortForwardTornDownError()
    }
    const provider = this.providers.find((candidate) => candidate.canHandle(conn))
    if (!provider) {
      throw new Error('SSH connection is not established')
    }

    let forward: StartedPortForward<TConnection> | null = null
    const starting: ForwardInTransit = {
      kind: 'starting',
      connectionId,
      localPort,
      closed: false,
      settled: Promise.resolve()
    }
    const settled = (async (): Promise<StartedPortForward<TConnection>> => {
      const started = await provider.start(conn, {
        id,
        connectionId,
        localHost: '127.0.0.1',
        localPort,
        remoteHost,
        remotePort,
        label,
        onUnexpectedClose: (entry, reason) => {
          const active = this.forwards.get(id)
          if (active !== forward) {
            return
          }
          this.forwards.delete(id)
          this.callbacks.onForwardClosed?.(entry, reason)
        }
      })
      // Check during registration so teardown cannot miss this forward.
      if (starting.closed || conn.isDisposed()) {
        await started.close()
        throw new PortForwardTornDownError()
      }
      forward = started
      this.forwards.set(id, started)
      return started
    })()
    starting.settled = settled
    this.inTransit.add(starting)
    try {
      return (await settled).entry
    } finally {
      this.inTransit.delete(starting)
    }
  }

  async updateForward(
    id: string,
    conn: TConnection,
    localPort: number,
    remoteHost: string,
    remotePort: number,
    label?: string
  ): Promise<PortForwardEntry> {
    const existing = this.forwards.get(id)
    if (!existing) {
      throw new Error(`Port forward "${id}" not found`)
    }
    const oldEntry = { ...existing.entry }

    // Await OS port release before same-port edits or rebind can fail EADDRINUSE.
    await this.removeForwardAsync(id)

    try {
      return await this.addForwardWithId(
        oldEntry.id,
        oldEntry.connectionId,
        conn,
        localPort,
        remoteHost,
        remotePort,
        label
      )
    } catch (err) {
      if (err instanceof PortForwardTornDownError) {
        throw err
      }
      // Rollback with the original id so renderer references stay valid.
      try {
        await this.addForwardWithId(
          oldEntry.id,
          oldEntry.connectionId,
          conn,
          oldEntry.localPort,
          oldEntry.remoteHost,
          oldEntry.remotePort,
          oldEntry.label
        )
      } catch {}
      throw err
    }
  }

  removeForward(id: string): PortForwardEntry | null {
    const forward = this.forwards.get(id)
    if (!forward) {
      return null
    }
    forward.dispose()
    this.forwards.delete(id)
    return forward.entry
  }

  async removeForwardAndWait(id: string): Promise<PortForwardEntry | null> {
    return this.removeForwardAsync(id)
  }

  // Rebind callers must await async listener close or process exit.
  private removeForwardAsync(id: string, tornDown = false): Promise<PortForwardEntry | null> {
    const forward = this.forwards.get(id)
    if (!forward) {
      return Promise.resolve(null)
    }
    this.forwards.delete(id)
    return this.closeTrackedForward(id, forward, tornDown)
  }

  private closeTrackedForward(
    id: string,
    forward: StartedPortForward<TConnection>,
    tornDown: boolean
  ): Promise<PortForwardEntry> {
    const closing: ForwardInTransit = {
      kind: 'closing',
      connectionId: forward.entry.connectionId,
      localPort: forward.entry.localPort,
      closed: true,
      tornDown,
      settled: Promise.resolve()
    }
    const settled = forward
      .close()
      .then(() => {
        this.pendingCleanup.delete(id)
        return forward.entry
      })
      .catch((error) => {
        if (closing.tornDown) {
          this.pendingCleanup.set(id, forward)
        } else if (!this.forwards.has(id)) {
          this.forwards.set(id, forward)
        }
        throw error
      })
      .finally(() => this.inTransit.delete(closing))
    closing.settled = settled
    this.inTransit.add(closing)
    return settled
  }

  listForwards(connectionId?: string): PortForwardEntry[] {
    const entries: PortForwardEntry[] = []
    for (const { entry } of this.forwards.values()) {
      if (!connectionId || entry.connectionId === connectionId) {
        entries.push(entry)
      }
    }
    return entries
  }

  /** Whether a listed forward still rides `conn`: a reconnect leaves an ssh2 listener on its old client. */
  isForwardServing(id: string, conn: TConnection): boolean {
    const forward = this.forwards.get(id)
    return forward !== undefined && forward.isLive?.(conn) !== false
  }

  /** Local ports held by forwards, including ones still starting, closing, or awaiting retry cleanup. */
  heldLocalPorts(): number[] {
    return [
      ...[...this.forwards.values(), ...this.pendingCleanup.values()].map(
        ({ entry }) => entry.localPort
      ),
      ...[...this.inTransit].map((forward) => forward.localPort).filter((port) => port > 0)
    ]
  }

  async removeAllForwards(connectionId: string): Promise<void> {
    await this.closeAndSettle(connectionId)
  }

  async closeStaleForwards(connectionId: string, conn: TConnection): Promise<PortForwardEntry[]> {
    const stale = [...this.forwards.entries()]
      .filter(([, forward]) => forward.entry.connectionId === connectionId)
      .filter(([, forward]) => forward.isLive?.(conn) === false)
      .map(([id]) => id)
    const removed = await Promise.all(stale.map((id) => this.removeForwardAsync(id)))
    return removed.filter((entry): entry is PortForwardEntry => entry !== null)
  }

  async closeAll(): Promise<void> {
    await this.closeAndSettle()
  }

  /** Wait for all owned starts/closes, including those underway before teardown, to release their ports. */
  private async closeAndSettle(connectionId?: string): Promise<void> {
    const owned = (owner: string): boolean => connectionId === undefined || owner === connectionId
    const toRemove = [...this.forwards.entries()]
      .filter(([, { entry }]) => owned(entry.connectionId))
      .map(([id]) => id)
    const toRetry = [...this.pendingCleanup.entries()].filter(([, { entry }]) =>
      owned(entry.connectionId)
    )
    const inTransit = [...this.inTransit].filter((forward) => owned(forward.connectionId))
    for (const forward of inTransit) {
      forward.closed = true
      forward.tornDown = true
    }
    const removals = toRemove.map((id) => this.removeForwardAsync(id, true))
    const retries = toRetry.map(([id, forward]) => {
      this.pendingCleanup.delete(id)
      return this.closeTrackedForward(id, forward, true)
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const startWait = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, TEARDOWN_START_WAIT_MS)
    })
    const settled = inTransit.map((forward) =>
      forward.kind === 'starting'
        ? Promise.race([forward.settled.catch(() => undefined), startWait])
        : forward.settled
    )
    let results: PromiseSettledResult<unknown>[]
    try {
      results = await Promise.allSettled([...removals, ...retries, ...settled])
    } finally {
      clearTimeout(timer)
    }
    const firstFailure = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    )
    if (firstFailure) {
      throw firstFailure.reason
    }
  }

  dispose(): void {
    for (const id of this.forwards.keys()) {
      this.removeForward(id)
    }
    for (const forward of this.pendingCleanup.values()) {
      forward.dispose()
    }
    this.pendingCleanup.clear()
  }
}
