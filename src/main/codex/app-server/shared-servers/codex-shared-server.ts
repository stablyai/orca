import {
  spawnCodexAppServerConnection,
  spawnRelayedCodexAppServerConnection
} from '../codex-app-server-connection'
import type { CodexAppServerConnection } from '../codex-app-server-connection-types'
import { CodexThreadClosings } from '../codex-thread-closings'
import {
  stopCodexSharedChatWorkload,
  unsubscribeCodexThreads,
  type CodexSharedServerProcessSweep
} from './codex-shared-server-chat-workload'
import type { CodexSharedServerFrame } from './codex-shared-server-frames'
import type { DescendantTreeVerdict } from '../../../pty/process-retirement/pty-descendant-exit-verification'
import type { CodexSharedServerSpec } from './codex-shared-server-key'
import type { CodexSharedServerLease } from './codex-shared-server-lease'
import type { CodexLeaseRelease, CodexSharedLeaseHost } from './codex-shared-lease-host'
import { CodexSharedServerBacklog } from './codex-shared-server-backlog'
import { CodexSharedServerKeep } from './codex-shared-server-keep'
import { codexSharedRelayAs } from './codex-shared-server-relay'
import { startCodexSharedServer, type CodexSharedServerRelayed } from './codex-shared-server-start'
import { CodexSharedServerTurns } from './codex-shared-server-turns'
import { stopSharedServerLeaseWriter } from './codex-shared-server-writer-stop'
import { CodexSharedServerRouter } from './codex-shared-server-router'
import { withCodexSharedRequestDeadlines } from './codex-shared-server-request-deadline'
import { providerRelayHasOtherRunParts } from '../../../provider-relay/provider-relay-placed-records'
import { providerRelayQuitting } from '../../../provider-relay/app-provider-relays'

const RELEASE_REQUEST_TIMEOUT_MS = 5_000
const NO_OWNER_ERROR_CODE = -32000

/** One Codex app-server many chats lease; each chat's threads route to that chat alone. */
export class CodexSharedServer implements CodexSharedLeaseHost {
  readonly leases = new Set<CodexSharedServerLease>()
  /** Not offered to new chats; stops once its last chat leaves. */
  draining = false
  private deadlineMissed = false
  private hasExited = false
  private reaping: Promise<void> | null = null
  /** Threads a leaving chat is still cleaning up; a chat resuming one waits for that. */
  private readonly releasingThreads = new Map<string, Promise<void>>()
  private readonly releases = new WeakMap<CodexSharedServerLease, Promise<CodexLeaseRelease>>()
  readonly turns = new CodexSharedServerTurns()
  readonly threadClosings = new CodexThreadClosings()
  private readonly backlogs = new CodexSharedServerBacklog(
    () => this.physicalConnection,
    this.leases
  )
  readonly keep: CodexSharedServerKeep = new CodexSharedServerKeep(this)
  readonly router = new CodexSharedServerRouter(
    () => this.leases,
    (frame) => this.refuse(frame),
    () => this.relay?.requests
  )
  readonly ready: Promise<void>

  constructor(
    readonly spec: CodexSharedServerSpec,
    private readonly onEnded: (server: CodexSharedServer) => void,
    connect: typeof spawnCodexAppServerConnection = spawnCodexAppServerConnection,
    readonly sweep?: CodexSharedServerProcessSweep,
    /** Run under the terminal daemon (a kept one's relay and chats, when it is reattached). */
    readonly relayed?: CodexSharedServerRelayed
  ) {
    const opener = relayed
      ? spawnRelayedCodexAppServerConnection(
          codexSharedRelayAs(relayed.chatKey, this.keep, relayed.attach)
        )
      : connect
    this.ready = startCodexSharedServer(
      this,
      withCodexSharedRequestDeadlines(opener, this.requestTimedOut),
      relayed
    )
  }

  /** The transport, once connected (startCodexSharedServer sets it). */
  physicalConnection: CodexAppServerConnection | null = null

  /** Present once the daemon runs it, so its chats can outlive this app. */
  get relay(): CodexSharedServerKeep | undefined {
    return this.physicalConnection?.relay ? this.keep : undefined
  }

  /** A chat left: a close waiting on a change re-checks. */
  ended = (): void => (this.turns.changed(), this.onEnded(this))

  get pid(): number | undefined {
    return this.physicalConnection?.pid
  }

  get exited(): boolean {
    return this.hasExited
  }

  get closed(): boolean {
    return this.hasExited || this.physicalConnection === null || this.physicalConnection.closed
  }

  get connection(): CodexAppServerConnection {
    if (!this.physicalConnection) {
      throw new Error('codex shared app-server is not running')
    }
    return this.physicalConnection
  }

  requestTimedOut = (method: string, timeoutMs: number): void => {
    if (!this.deadlineMissed && !this.closed) {
      this.deadlineMissed = true
      this.draining = true
      console.warn(
        `[codex-shared-server] pid ${this.pid ?? '?'} did not answer ${method} within ${timeoutMs} ms; draining it`
      )
    }
  }

  claim = (threadId: string, lease: CodexSharedServerLease, opened?: boolean, history?: boolean) =>
    this.router.claim(threadId, lease, opened, history)

  backlog = (lease: CodexSharedServerLease, deltaBytes: number): void =>
    this.backlogs.change(lease, deltaBytes)
  /** True the first time an answer to this request may be sent. */
  answer = (id: number | string): boolean => this.relay?.requests.answer(id) ?? true
  turnsChanged = (): void => this.turns.changed()
  hasRunningTurn = (threads: Iterable<string>): boolean =>
    [...threads].some((threadId) => this.turns.runningOn(threadId) !== undefined)

  releaseMayProve(lease: CodexSharedServerLease): Promise<boolean> {
    const others = this.leases.size
    const threads = (): string[] => [...lease.threads, ...lease.abandonedThreads]
    const running = (): string[] => threads().flatMap((id) => this.turns.runningOn(id) ?? [])
    // A running turn no Stop has interrupted yet (a helper that started late) wakes the retry.
    const seen = lease.interruptedTurns
    return this.turns.waitUntil(
      () =>
        this.hasExited ||
        this.leases.size < others ||
        running().some((turnId) => !seen.has(turnId) && !lease.refusedInterrupts.has(turnId)) ||
        (!lease.readsFailed &&
          lease.pendingOpens.size === 0 &&
          !this.turns.anyStartPending(threads()) &&
          !this.hasRunningTurn(threads())),
      // A failed read may pass once the server recovers, unannounced: retry, 30 s backing off to 5 min.
      lease.readsFailed ? Math.min(30_000 * 2 ** lease.readRetries++, 300_000) : null
    )
  }

  trackTurnStart(threadId: string, request: Promise<unknown>): void {
    this.turns.trackStart(threadId, request)
  }

  noteTurnStarted(threadId: string, turnId: string): void {
    this.turns.noteStarted(threadId, turnId)
  }

  /** Interrupts the chat's turns and waits for each to end, then stops its commands and
   *  unsubscribes the threads no later chat claimed. A turn that won't end keeps the chat on the
   *  server (its threads still routed to it) so a later close can try again; the server is
   *  stopped for proof only when no other chat is on it. */
  release(lease: CodexSharedServerLease): Promise<CodexLeaseRelease> {
    // Every caller (a close racing a failure's cleanup) waits on the one cleanup and its proof.
    let releasing = this.releases.get(lease)
    if (!releasing) {
      releasing = this.leases.has(lease)
        ? this.releaseLease(lease)
        : Promise.resolve({
            writerStopped: true,
            workloadGone: this.workloadVerdict() === 'exited'
          })
      this.releases.set(lease, releasing)
    }
    return releasing
  }

  private async releaseLease(lease: CodexSharedServerLease): Promise<CodexLeaseRelease> {
    let done = (): void => {}
    const released = new Promise<void>((resolve) => {
      done = resolve
    })
    // Abandoned threads too, so another chat can't resume one while this cleanup still runs.
    const fenced = [...lease.threads, ...lease.abandonedThreads]
    for (const threadId of fenced) {
      this.releasingThreads.set(threadId, released)
    }
    let result: CodexLeaseRelease = { writerStopped: false, workloadGone: false }
    try {
      result = await this.stopLeaseWork(lease)
      return result
    } finally {
      if (!result.writerStopped && !this.hasExited) {
        // Still running here: the chat keeps its threads and its place until a retry proves it.
        this.releases.delete(lease)
      } else {
        this.leases.delete(lease)
        if (lease.sessionId !== null && result.writerStopped && result.workloadGone) {
          this.keep.partEnded(lease.sessionId, lease.id)
        }
        this.turns.changed()
        this.router.openSettled()
        this.onEnded(this)
        // A chat may have left an unproven close while a sibling still used the server.
        if (!this.closed && this.leases.size > 0 && this.canRetireAfterDeadline(lease)) {
          void this.physicalConnection?.close().catch(() => {})
        }
      }
      for (const threadId of fenced) {
        if (this.releasingThreads.get(threadId) === released) {
          this.releasingThreads.delete(threadId)
        }
      }
      done()
    }
  }

  private async stopLeaseWork(lease: CodexSharedServerLease): Promise<CodexLeaseRelease> {
    const physical = this.physicalConnection
    if (!physical) {
      return { writerStopped: true, workloadGone: true }
    }
    if (this.closed && !this.hasExited) {
      // A broken transport proves nothing about the process or its turns; only its exit does.
      await this.stop()
    }
    if (this.hasExited) {
      return this.reapedVerdict()
    }
    const writerStopped = await stopSharedServerLeaseWriter(this, lease, RELEASE_REQUEST_TIMEOUT_MS)
    if (!writerStopped && !this.hasExited) {
      await this.stopIfAlone(lease)
    }
    if (this.hasExited) {
      // An exit mid-wait ends every turn waiter without a turn/completed; only the reaped tree
      // can prove this chat's commands are gone.
      return this.reapedVerdict()
    }
    if (!writerStopped) {
      return { writerStopped: false, workloadGone: false }
    }
    // Only now do the chat's threads stop routing to it; their late frames are refused.
    this.leases.delete(lease)
    // A helper named only in history never loaded here: nothing to list, stop or unsubscribe.
    const owned = this.router.release(lease).filter((threadId) => lease.liveThreads.has(threadId))
    // Threads that opened after the chat left are let go here, and their commands stopped below.
    const abandonedGone = (await Promise.all(lease.abandoning)).every(Boolean)
    // Turns ending doesn't end the commands they started; the chat's own are stopped alone. Each
    // step runs even if an earlier one failed; any failure leaves the workload unproven.
    const commandsGone = await stopCodexSharedChatWorkload({
      rpc: physical,
      threads: [...owned, ...lease.abandonedThreads],
      leaseId: lease.id,
      ...(this.sweep ? { sweep: this.sweep } : {}),
      serverPid: this.pid,
      ...(physical.watcherPid !== undefined ? { watcherPid: physical.watcherPid } : {}),
      timeoutMs: RELEASE_REQUEST_TIMEOUT_MS
    }).catch(() => false)
    // A chat that resumed one of these threads here owns its subscription now; abandoned threads
    // were already let go by abandon().
    const unsubscribed = await unsubscribeCodexThreads(
      physical,
      owned.filter((threadId) => !this.router.isClaimed(threadId)),
      RELEASE_REQUEST_TIMEOUT_MS,
      this.threadClosings
    )
    const workloadGone = abandonedGone && commandsGone && unsubscribed
    if (!workloadGone && !this.hasExited) {
      await this.stopIfAlone(lease)
    }
    return this.hasExited ? this.reapedVerdict() : { writerStopped: true, workloadGone }
  }

  private async reapedVerdict(): Promise<CodexLeaseRelease> {
    await this.afterReap()
    return { writerStopped: true, workloadGone: this.workloadVerdict() === 'exited' }
  }

  abandon(threadId: string, lease: CodexSharedServerLease): Promise<boolean> {
    // The chat's own provisional claim (a resume it gave up on) is let go; another chat's isn't.
    this.router.unclaim(threadId, lease)
    if (this.router.isClaimed(threadId)) {
      return Promise.resolve(true)
    }
    this.router.retire(threadId)
    lease.abandonedThreads.add(threadId)
    const letGo =
      !this.physicalConnection || this.closed
        ? Promise.resolve(false)
        : unsubscribeCodexThreads(
            this.physicalConnection,
            [threadId],
            RELEASE_REQUEST_TIMEOUT_MS,
            this.threadClosings
          )
    lease.abandoning.add(letGo)
    return letGo
  }

  threadReleased(threadId: string): Promise<void> {
    return this.releasingThreads.get(threadId) ?? Promise.resolve()
  }

  /** A chat's work that its own cleanup couldn't stop or prove gone: with no other chat on the
   *  server, stop the server (its exit reaps the tree); else drain it so it ends with the last. */
  private async stopIfAlone(lease: CodexSharedServerLease): Promise<void> {
    this.draining = true
    // A reattached server may run kept work of chats not open here yet: those count as others.
    const others =
      [...this.leases].some((other) => other !== lease) ||
      this.physicalConnection?.relay?.reattached === true
    if ((others && !this.canRetireAfterDeadline(lease)) || !this.physicalConnection) {
      console.warn(`[codex-shared-server] pid ${this.pid ?? '?'}: chat work outlived cleanup`)
      return
    }
    await this.physicalConnection.close()
  }

  private canRetireAfterDeadline(releasing: CodexSharedServerLease): boolean {
    if (!this.deadlineMissed || providerRelayQuitting()) {
      return false
    }
    const leases = [...this.leases]
    if (leases.some((lease) => lease.open || lease.handedOff)) {
      return false
    }
    if (!this.physicalConnection?.relay?.reattached) {
      return true
    }
    // A kept chat may still have work here even if it has not reopened in this app.
    const relayId = this.relayed?.attach?.info.relayId
    const closing = new Map(leases.concat(releasing).map((lease) => [lease.sessionId, lease.id]))
    return (
      relayId !== undefined &&
      !providerRelayHasOtherRunParts(
        relayId,
        (sessionId, workload) =>
          this.keep.endedChats.has(sessionId) || closing.get(sessionId) === workload
      )
    )
  }

  /** Whether the process's descendants (the chats' commands) were proven gone when it closed. */
  workloadVerdict(): DescendantTreeVerdict {
    if (!this.physicalConnection) {
      return 'exited'
    }
    return this.physicalConnection.closeResult?.tree ?? 'unverifiable'
  }

  /** Settles once an exited server's process tree has been reaped and judged. */
  afterReap(): Promise<void> {
    return this.reaping ?? Promise.resolve()
  }

  /** Stops the process (only the pool calls this, for a server with no chats left); resolves
   *  whether its exit is proven. */
  async stop(): Promise<boolean> {
    this.draining = true
    await this.ready.catch(() => {})
    if (!this.physicalConnection) {
      return true
    }
    return (
      (await this.physicalConnection.close()) &&
      this.physicalConnection.closeResult?.root === 'exited'
    )
  }

  refuse(frame: CodexSharedServerFrame): void {
    if (frame.kind !== 'request' || this.closed || this.keep.toDaemon) {
      // Handed to its daemon, a request waits there for the next attach: never answered here.
      return
    }
    // A relayed server's request a leaving chat can't answer waits for its thread's next chat.
    if (this.relay?.requests.unclaim(frame, (id) => this.router.isRetired(id))) {
      return
    }
    if (this.answer(frame.request.id)) {
      this.physicalConnection?.respondWithError(
        frame.request.id,
        NO_OWNER_ERROR_CODE,
        'no Orca chat holds this thread'
      )
    }
  }

  exitedWith(error: Error): void {
    if (this.hasExited) {
      return
    }
    this.hasExited = true
    this.draining = true
    this.turns.endAll()
    this.threadClosings.dispose()
    this.backlogs.dispose()
    // Root exit says nothing of the commands it ran; reap and judge the tree for every chat.
    const physical = this.physicalConnection
    this.reaping = physical
      ? physical.close().then(
          () => {},
          () => {}
        )
      : Promise.resolve()
    // Every chat on it sees its own unexpected exit and reopens its thread on its next send.
    for (const lease of this.leases) {
      lease.fail(error, false)
    }
    this.leases.clear()
    this.router.clear()
    this.onEnded(this)
  }
}
