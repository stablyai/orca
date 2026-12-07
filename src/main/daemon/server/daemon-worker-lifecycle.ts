import type { Socket } from 'node:net'
import { supportsWorkerLifecycleNodePtyOwner } from './daemon-worker-lifecycle-owner'
import { startWorkerLifecycleBroker } from '../../pty/worker-lifecycle/native-worker-lifecycle-broker'
import {
  cleanupWorkerLifecycleStartup,
  workerLifecycleEntryIdentity,
  authenticateWorkerLifecycleStartup,
  finishWorkerLifecycleCleanup,
  drainWorkerLifecycleCleanup,
  deliverWorkerLifecycleStart,
  type WorkerLifecycleEntry as Entry
} from './daemon-worker-lifecycle-startup'
import type { WorkerLifecyclePtyEvent } from '../../pty/worker-lifecycle/worker-lifecycle-pty-contract'
import {
  parseWorkerLifecycleControl,
  parseWorkerLifecyclePlan
} from '../protocol/daemon-worker-lifecycle-protocol'
import type { Session } from '../sessions/session'
import * as sessionLifecycle from '../sessions/session-worker-lifecycle'
import type { SubprocessHandle } from '../sessions/session-subprocess-handle'
import type { DaemonClientConnections } from './daemon-client-connections'
import type { DaemonFileLog } from '../observability/daemon-file-log'
import type { DaemonStreamDataBatcher } from '../transport/stream/daemon-stream-data-batcher'

export type WorkerLifecycleSessionLaunch = {
  assertCurrent(): void
  attach(session: Session, subprocess: SubprocessHandle): void
  close(): void
}

const unavailable = (): Error => new Error('worker_lifecycle_unavailable')

/** Grants belong to one authenticated socket pair and one physical PTY; reconnect never adopts them. */
export class DaemonWorkerLifecycle {
  private readonly entries = new Map<string, Entry>()
  private readonly attempted = new Set<string>()
  private readonly pendingCleanup = new Map<Entry, Promise<void>>()
  private disposal?: Promise<void>

  constructor(
    private readonly connections: DaemonClientConnections,
    private readonly streams: DaemonStreamDataBatcher,
    private readonly log?: Pick<DaemonFileLog, 'log'>
  ) {}

  prepare(
    clientId: string,
    socket: Socket | undefined,
    sessionId: string,
    input: unknown
  ): WorkerLifecycleSessionLaunch {
    const plan = parseWorkerLifecyclePlan(input)
    const client = this.connections.get(clientId)
    if (
      !supportsWorkerLifecycleNodePtyOwner() ||
      this.disposal ||
      !client?.authenticatedPairEstablished ||
      client.controlSocket !== socket ||
      !client.streamSocket ||
      this.attempted.has(plan.launchId) ||
      this.entries.size >= 128 ||
      [...this.entries.values()].some((entry) => entry.sessionId === sessionId)
    ) {
      throw unavailable()
    }
    if (this.attempted.size >= 1024) {
      throw new Error('worker_lifecycle_launch_capacity_exhausted')
    }
    this.attempted.add(plan.launchId)
    const entry: Entry = {
      plan,
      sessionId,
      client,
      control: client.controlSocket,
      stream: client.streamSocket,
      abort: new AbortController(),
      phase: 'preparing'
    }
    this.entries.set(plan.launchId, entry)
    return {
      assertCurrent: () => {
        if (!this.current(entry)) {
          this.close(entry)
          throw unavailable()
        }
      },
      attach: (session, subprocess) => {
        if (entry.session || session.sessionId !== sessionId || !this.current(entry)) {
          throw unavailable()
        }
        entry.session = session
        entry.subprocess = subprocess
        sessionLifecycle.bind(session, () => this.close(entry))
        void session.physicalCompletion.then(() => this.close(entry))
        void this.start(entry, session, subprocess).catch(() => this.close(entry))
      },
      close: () => this.close(entry)
    }
  }

  private pairCurrent(entry: Entry): boolean {
    return (
      entry.phase !== 'closed' &&
      this.connections.get(entry.client.clientId) === entry.client &&
      entry.client.authenticatedPairEstablished &&
      entry.client.controlSocket === entry.control &&
      entry.client.streamSocket === entry.stream &&
      !entry.control.destroyed &&
      !entry.stream.destroyed
    )
  }

  private current(entry: Entry): boolean {
    // An observed owner-policy loss retires this grant permanently, even if env later returns.
    if (!supportsWorkerLifecycleNodePtyOwner()) {
      this.close(entry)
      return false
    }
    return (
      this.pairCurrent(entry) &&
      entry.subprocess?.isInputClosed?.() !== true &&
      (!entry.session || (entry.session.isAlive && entry.session.getMasterFd() !== null))
    )
  }

  private emit(entry: Entry, event: WorkerLifecyclePtyEvent): void {
    if (!(event.kind === 'closed' ? this.pairCurrent(entry) : this.current(entry))) {
      throw unavailable()
    }
    this.streams.enqueueControlEvent(entry.client.clientId, entry.sessionId, {
      type: 'event',
      event: 'workerLifecycle',
      sessionId: entry.sessionId,
      payload: event
    })
    this.streams.flush(entry.client.clientId)
  }

  private async start(entry: Entry, session: Session, subprocess: SubprocessHandle): Promise<void> {
    if (
      subprocess.startupCommandDeliveredInShellArgs ||
      !['/bin/zsh', '/bin/bash'].includes(subprocess.shellPath ?? '')
    ) {
      throw unavailable()
    }
    const shellPid = await sessionLifecycle.waitForIdentity(session, entry.abort.signal)
    const fd = session.getMasterFd()
    if (!this.current(entry) || fd === null) {
      throw unavailable()
    }
    entry.brokerPending = startWorkerLifecycleBroker({
      executable: entry.plan.helperPath,
      socketRoot: entry.plan.socketRoot,
      masterFd: fd,
      signal: entry.abort.signal,
      onClosed: () => this.close(entry),
      beforeDirectoryCleanup: () => cleanupWorkerLifecycleStartup(entry, this.log),
      onAuthenticated: (codex) =>
        authenticateWorkerLifecycleStartup(
          entry,
          () => this.current(entry) && entry.session === session && session.getMasterFd() === fd,
          this.log,
          () =>
            this.emit(entry, {
              ...workerLifecycleEntryIdentity(entry),
              kind: 'authenticated',
              codex
            })
        ),
      onRequest: (request, signal) =>
        new Promise((resolve, reject) => {
          if (
            !this.current(entry) ||
            signal.aborted ||
            entry.pending ||
            (entry.phase !== 'active' && entry.phase !== 'activating')
          ) {
            reject(unavailable())
            return
          }
          entry.pending = { id: request.id, resolve, reject }
          this.emit(entry, { ...workerLifecycleEntryIdentity(entry), kind: 'request', request })
        })
    })
    const broker = await entry.brokerPending
    entry.broker = broker
    if (!this.current(entry) || session.getMasterFd() !== fd) {
      throw unavailable()
    }
    await broker.register({
      anchorMode: subprocess.shellIsRootChild ? 'login' : 'shell',
      anchorPid: session.pid,
      shellPid,
      codexNativePath: entry.plan.codexNativePath,
      launcherPaths: entry.plan.launcherPaths
    })
    if (!this.current(entry) || session.getMasterFd() !== fd) {
      throw unavailable()
    }
    entry.phase = 'ready'
    this.emit(entry, {
      ...workerLifecycleEntryIdentity(entry),
      kind: 'ready',
      socketPath: broker.socketPath,
      broker: broker.broker
    })
  }

  async control(clientId: string, socket: Socket, input: unknown): Promise<Record<string, never>> {
    const control = parseWorkerLifecycleControl(input)
    const entry = this.entries.get(control.launchId)
    if (
      !entry ||
      entry.client.clientId !== clientId ||
      entry.control !== socket ||
      !this.current(entry) ||
      entry.sessionId !== control.sessionId ||
      entry.session?.incarnationId !== control.incarnationId
    ) {
      throw unavailable()
    }
    try {
      switch (control.action) {
        case 'start':
          await deliverWorkerLifecycleStart(entry, control, () => this.current(entry), this.log)
          break
        case 'activate':
          if (entry.phase !== 'authenticated' || !entry.broker) {
            throw unavailable()
          }
          entry.phase = 'activating'
          await entry.broker.activate()
          if (!this.current(entry)) {
            throw unavailable()
          }
          entry.phase = 'active'
          break
        case 'response': {
          if (
            (entry.phase !== 'active' && entry.phase !== 'activating') ||
            entry.pending?.id !== control.id
          ) {
            throw unavailable()
          }
          const pending = entry.pending
          entry.pending = undefined
          pending.resolve(control.result)
          break
        }
        case 'revoke':
          this.close(entry)
          break
      }
      return {}
    } catch (error) {
      this.close(entry)
      await cleanupWorkerLifecycleStartup(entry, this.log)
      throw error
    }
  }

  closeClient(clientId: string): void {
    for (const entry of this.entries.values()) {
      if (entry.client.clientId === clientId) {
        this.close(entry)
      }
    }
  }

  cancel(clientId: string, socket: Socket, sessionId: string): void {
    for (const entry of this.entries.values()) {
      if (
        entry.client.clientId === clientId &&
        entry.control === socket &&
        entry.sessionId === sessionId
      ) {
        this.close(entry)
      }
    }
  }

  closeSession(sessionId: string): void {
    for (const entry of this.entries.values()) {
      if (entry.sessionId === sessionId) {
        this.close(entry)
      }
    }
  }

  dispose(): Promise<void> {
    for (const entry of this.entries.values()) {
      this.close(entry)
    }
    return (this.disposal ??= drainWorkerLifecycleCleanup(this.pendingCleanup, this.log))
  }

  private close(entry: Entry): void {
    if (entry.phase === 'closed') {
      return
    }
    // Physical exit invalidates authority, but its original socket pair must still hear revocation.
    if (entry.session && this.pairCurrent(entry)) {
      try {
        this.emit(entry, { ...workerLifecycleEntryIdentity(entry), kind: 'closed' })
      } catch {}
    }
    entry.phase = 'closed'
    this.entries.delete(entry.plan.launchId)
    entry.pending?.reject(unavailable())
    entry.pending = undefined
    entry.abort.abort()
    entry.broker?.close()
    const cleanup = finishWorkerLifecycleCleanup(entry, this.log).finally(() =>
      this.pendingCleanup.delete(entry)
    )
    this.pendingCleanup.set(entry, cleanup)
  }
}
