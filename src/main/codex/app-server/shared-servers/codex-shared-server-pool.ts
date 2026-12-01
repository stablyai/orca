import {
  spawnCodexAppServerConnection,
  type CodexAppServerLaunch
} from '../codex-app-server-connection'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from '../codex-app-server-connection-types'
import { codexSharedServerSpec } from './codex-shared-server-key'
import { CodexSharedServerLease } from './codex-shared-server-lease'
import { CodexSharedServer } from './codex-shared-server'
import type { CodexSharedServerProcessSweep } from './codex-shared-server-chat-workload'
import { CodexSharedServerMemoryCeiling } from './codex-shared-server-memory-ceiling'
import {
  CodexSharedServerUncontainedError,
  CodexSharedServerWindowsJob
} from './codex-shared-server-windows-job'
import {
  onProviderRelayQuit,
  providerRelayQuitting,
  providerRelayRouteInstalled
} from '../../../provider-relay/app-provider-relays'
import {
  forgetListedProviderRelayChat,
  noteProviderRelayReattachedFromLastRun
} from '../../../provider-relay/provider-relay-launch-inventory'
import { codexSharedRelayChatKey, onCodexSharedRelayChats } from './codex-shared-server-relay'
import { codexPooledRunOf } from './codex-shared-server-kept-runs'
import { CodexKeptServers } from './codex-shared-server-kept-servers'
import {
  abortError,
  CodexSharedServerGenerationCredits,
  CodexSharedServerGenerationsByKey,
  countCodexSharedServerGenerations,
  MAX_CODEX_SHARED_SERVER_GENERATIONS
} from './codex-shared-server-generation-cap'

export { MAX_CODEX_SHARED_SERVER_GENERATIONS }

/** A server with no chats waits this long for the next one before it stops. */
const IDLE_SERVER_STOP_MS = 60_000

export type CodexSharedServerOpenOptions = {
  sessionId: string
  /** Its run may outlive this app; false for a chat whose tools end with it (a bot's). */
  keepable?: boolean
  /** skills/extraRoots/set replaces the whole process's list, so the roots are part of the key. */
  skillRoots: readonly string[]
  /** What the launch's `codex --version` reported; part of the drain generation. */
  codexVersion?: string | null
  /** Cancels waiting when both generation credits for this launch key are occupied. */
  signal?: AbortSignal
}

/** One server per launch key serves every chat on it; a new one starts only once it drains. */
export class CodexSharedServerPool {
  private readonly servers = new Map<string, CodexSharedServer[]>()
  private readonly idleTimers = new Map<CodexSharedServer, ReturnType<typeof setTimeout>>()
  /** Out of selection, kept until their exit is proven so none is orphaned. */
  private readonly stopping = new CodexSharedServerGenerationsByKey<CodexSharedServer>()
  /** Stops that couldn't prove an exit, retried when the next chat opens. */
  private readonly unproven = new CodexSharedServerGenerationsByKey<CodexSharedServer>()
  /** Waiters blocked on the two-generation cap per launch key; woken on physical settlement. */
  private readonly credits = new CodexSharedServerGenerationCredits()
  /** Windows: settles once the server's tree is proven held in its job, after it is ready. */
  private readonly contained = new WeakMap<CodexSharedServer, Promise<void>>()
  private readonly ceiling = new CodexSharedServerMemoryCeiling(
    () => this.allServers(),
    (server) => this.onServerFreed(server)
  )
  /** Relayed servers by relay, and the kept ones a chat's run is on. */
  readonly kept = new CodexKeptServers({
    track: (server) => this.track(server),
    freed: (server) => this.onServerFreed(server),
    sweep: () => this.sweep
  })

  constructor(
    private readonly connect?: typeof spawnCodexAppServerConnection,
    private readonly sweep?: CodexSharedServerProcessSweep,
    /** Windows: each server's job; null when one can't be made. Undefined elsewhere. */
    private readonly createWindowsJob: () => CodexSharedServerWindowsJob | null | undefined = () =>
      process.platform === 'win32' ? CodexSharedServerWindowsJob.create() : undefined
  ) {
    onProviderRelayQuit(() => this.allServers().forEach((server) => server.keep.settleQuit()))
  }

  /** The daemon runs servers where it can (never on Windows, nor for an injected test spawn). */
  private get relaying(): boolean {
    return !this.connect && process.platform !== 'win32' && providerRelayRouteInstalled()
  }

  async open(
    launch: CodexAppServerLaunch,
    handlers: CodexAppServerConnectionHandlers,
    options: CodexSharedServerOpenOptions
  ): Promise<CodexAppServerConnection> {
    const keepable = options.keepable !== false
    const launchSpec = await codexSharedServerSpec(launch, options.skillRoots, options.codexVersion)
    // A chat whose run ends with this app (a bot's) never shares a server that outlives it.
    const spec =
      keepable || !this.relaying ? launchSpec : { ...launchSpec, key: `${launchSpec.key}:app` }
    this.ceiling.sampleIfStale()
    this.unproven.forEach((stale) => void this.stop(stale))
    // A kept run is reattached where it runs, and stays kept, even when this launch's tools would
    // end with the app (its thread is open there); only a new server is chosen by keepability.
    const run = this.relaying ? codexPooledRunOf(options.sessionId) : null
    const kept = run ? await this.kept.serverFor(options.sessionId, run, launchSpec) : null
    let server: CodexSharedServer
    for (;;) {
      server = kept ?? (await this.selectOrStartServer(spec, options.signal))
      if (kept || (!server.draining && !server.exited && !server.retirement.isRecoveryGeneration)) {
        break
      }
    }
    this.cancelIdleStop(server)
    if (kept) {
      // Its own commands keep their tag, and its threads come back with what they held.
      forgetListedProviderRelayChat(options.sessionId)
      noteProviderRelayReattachedFromLastRun(options.sessionId)
    }
    // Reserved before the server is ready, so concurrent opens join the same server.
    const lease = new CodexSharedServerLease(
      server,
      handlers,
      options.sessionId,
      spec.chatEnv,
      kept && run ? run.workload : null,
      keepable || kept !== null
    )
    server.leases.add(lease)
    server.keep.endedChats.delete(options.sessionId)
    try {
      await (this.contained.get(server) ?? server.ready)
      if (server.closed || (!kept && (server.draining || server.retirement.isRecoveryGeneration))) {
        throw new Error('codex shared app-server exited before the chat joined it')
      }
      this.kept.placeRun(options.sessionId, server, lease)
      await lease.announce()
      // The server can exit while onSpawned runs; that ends the reserved lease.
      if (lease.closed) {
        throw new Error('codex shared app-server exited before the chat joined it')
      }
    } catch (error) {
      if (lease.restored) {
        // A kept run's chat that couldn't join leaves its run as it was, for its next open.
        lease.endQuietly()
        server.leases.delete(lease)
      } else {
        await server.release(lease).catch(() => {})
      }
      throw error
    }
    return lease
  }

  private allServers(): CodexSharedServer[] {
    return [...[...this.servers.values()].flat(), ...this.stopping]
  }

  private liveServer(key: string): CodexSharedServer | undefined {
    return this.servers
      .get(key)
      ?.find(
        (server) => !server.draining && !server.exited && !server.retirement.isRecoveryGeneration
      )
  }

  private async selectOrStartServer(
    spec: CodexSharedServer['spec'],
    signal?: AbortSignal
  ): Promise<CodexSharedServer> {
    while (true) {
      if (signal?.aborted) {
        throw abortError(signal)
      }
      const live = this.liveServer(spec.key)
      if (live) {
        return live
      }
      const count = countCodexSharedServerGenerations(
        { servers: this.servers, stopping: this.stopping, unproven: this.unproven },
        spec.key
      )
      if (count < MAX_CODEX_SHARED_SERVER_GENERATIONS) {
        const started = this.startServer(spec)
        this.credits.notify(spec.key)
        return started
      }
      await this.credits.wait(spec.key, signal)
    }
  }

  private startServer(spec: CodexSharedServer['spec']): CodexSharedServer {
    const windowsJob = this.createWindowsJob()
    if (windowsJob === null) {
      throw new CodexSharedServerUncontainedError()
    }
    const connect = this.connect ?? spawnCodexAppServerConnection
    const server = new CodexSharedServer(
      spec,
      (ended) => this.onServerFreed(ended),
      windowsJob ? windowsJob.connect(connect) : connect,
      this.sweep,
      this.relaying && !windowsJob && !spec.key.endsWith(':app')
        ? { chatKey: codexSharedRelayChatKey(spec.key) }
        : undefined,
      (retiring) => this.stop(retiring)
    )
    this.track(server)
    if (windowsJob) {
      // A server its job can't hold couldn't end what chats leave running.
      const held = server.ready.then(() => windowsJob.requireHolds(server.pid, () => server.exited))
      held.catch(() => {
        // Its waiting chats leave silently: their open rejects and a fallback reuses their handlers.
        server.leases.clear()
        this.stop(server)
      })
      this.contained.set(server, held)
    }
    return server
  }

  private track(server: CodexSharedServer): CodexSharedServer {
    server.ready.catch(() => {
      if (server.physicalConnection && !server.treeSettled) {
        void this.stop(server)
      } else {
        this.remove(server)
      }
    })
    const group = this.servers.get(server.spec.key) ?? []
    group.push(server)
    this.servers.set(server.spec.key, group)
    this.kept.noteAttached(server)
    return server
  }

  /** Called when a chat leaves a server or the server exits. */
  private onServerFreed(server: CodexSharedServer): void {
    if (server.exited) {
      this.remove(server)
      if (server.treeSettled) {
        this.stopping.delete(server)
        this.unproven.delete(server)
        this.credits.notify(server.spec.key)
      } else if (server.reapDone) {
        this.stopping.delete(server)
        this.unproven.add(server)
      } else {
        this.stopping.add(server)
      }
      return
    }
    if (!server.retirement.isRecoveryGeneration) {
      this.credits.notify(server.spec.key)
    }
    server.keep.settleQuit()
    if (providerRelayQuitting() || server.leases.size > 0) {
      return
    }
    // A relayed one may run kept work of chats not open here: Codex says, after the idle wait.
    if (server.draining && !server.relay) {
      this.stop(server)
      return
    }
    if (!this.idleTimers.has(server)) {
      const timer = setTimeout(() => {
        this.idleTimers.delete(server)
        if (server.leases.size > 0 || providerRelayQuitting()) {
          return
        }
        void (server.relay ? this.retireRelayed(server) : this.stop(server))
      }, IDLE_SERVER_STOP_MS)
      timer.unref?.()
      this.idleTimers.set(server, timer)
    }
  }

  private cancelIdleStop(server: CodexSharedServer): void {
    clearTimeout(this.idleTimers.get(server))
    this.idleTimers.delete(server)
  }

  private async retireRelayed(server: CodexSharedServer): Promise<void> {
    const open = await server.keep.fencedOpenWork()
    if (server.leases.size > 0 || providerRelayQuitting() || server.exited) {
      server.keep.unfence()
      return
    }
    this.remove(server)
    void this.kept.handBack(server, open).then((handed) => {
      if (handed) {
        server.exitedWith(new Error('codex app-server handed back to its daemon'))
      } else if (!server.exited) {
        void this.stop(server)
      }
    })
  }

  private stop(server: CodexSharedServer): Promise<boolean> {
    this.remove(server)
    this.stopping.add(server)
    this.unproven.delete(server)
    return server.stop().then((proven) => {
      if (server.treeSettled) {
        this.stopping.delete(server)
        this.unproven.delete(server)
        this.credits.notify(server.spec.key)
        return true
      }
      if (proven && server.exited && !server.reapDone) {
        return false
      }
      this.stopping.delete(server)
      // No timer: its exit clears it, and the next chat to open retries the stop.
      console.warn(`[codex-shared-server] pid ${server.pid ?? '?'} has not proven its exit`)
      this.unproven.add(server)
      return false
    })
  }

  private remove(server: CodexSharedServer): void {
    this.cancelIdleStop(server)
    this.kept.forget(server)
    const remaining = this.servers.get(server.spec.key)?.filter((c) => c !== server)
    if (!remaining?.length) {
      this.servers.delete(server.spec.key)
    } else {
      this.servers.set(server.spec.key, remaining)
    }
  }
}

let pool: CodexSharedServerPool | null = null

/** Built on the first shared open, so a host that never opts in never creates it. */
export function sharedCodexServerPool(): CodexSharedServerPool {
  pool ??= new CodexSharedServerPool()
  return pool
}

onCodexSharedRelayChats({
  holds: (chatKey, relayId) => pool?.kept.holds(chatKey, relayId) ?? true
})
