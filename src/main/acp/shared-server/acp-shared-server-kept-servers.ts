import { createHash } from 'node:crypto'
import type { AgentSessionRunDaemon } from '../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError,
  keptProviderRelay,
  onProviderRelayQuit,
  type KeptProviderRelay
} from '../../provider-relay/app-provider-relays'
import {
  forgetListedProviderRelayChat,
  noteProviderRelayReattachedFromLastRun
} from '../../provider-relay/provider-relay-launch-inventory'
import { providerRelayRebinding } from '../../provider-relay/provider-relay-kept-rebind'
import { providerRelayPlacedRunOf } from '../../provider-relay/provider-relay-placed-records'
import { providerRelayRunGate } from '../../provider-relay/provider-relay-run-liveness'
import {
  acpSharedRelayAttemptId,
  adoptAcpKeptTempFolderForRelay
} from '../launch/acp-kept-temp-folders'
import { proveKeptAcpAttemptExited } from '../launch/acp-kept-temp-sweep'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import { AcpSharedServer } from './acp-shared-server'
import { loadAcpSharedServerKeepState } from './acp-shared-server-keep-state'
import {
  acpCredentialStoreKey,
  buildPooledSharedServerConfig,
  type AcpSharedServerSpec
} from './acp-shared-server-key'
import { onAcpSharedRelayChats } from './acp-shared-server-relay'
import { reattachRelayedSharedServerProcess } from './acp-shared-server-relay-reattach'
import type { AcpSharedServerPoolConfig } from './acp-shared-server-start'
import type { AcpSharedServerConfig, AcpSharedServerOpenInput } from './acp-shared-server-types'

export type AcpPooledRun = { relayId: string; daemon: AgentSessionRunDaemon; workload: string }

export function acpPooledRunOf(sessionId: string): AcpPooledRun | null {
  const run = providerRelayPlacedRunOf(sessionId)
  const workload = run?.placement.workload
  return run && workload
    ? { relayId: run.placement.relayId, daemon: run.placement.daemon, workload }
    : null
}

export async function acpPooledRunGate(sessionId: string): Promise<KeptProviderRelay | null> {
  const verdict = await providerRelayRunGate(sessionId, 'gone')
  if (verdict === 'gone') {
    if (providerRelayRebinding(sessionId)) {
      throw new KeptProviderRelayEndedError(sessionId)
    }
    return null
  }
  const kept = verdict === 'kept' ? keptProviderRelay(sessionId) : undefined
  if (!kept) {
    throw new KeptProviderRelayUnreachableError(sessionId)
  }
  return kept
}

type KeptPoolHost = Pick<AcpSharedServerConfig, 'onFreed' | 'onRetired' | 'onStopping'> & {
  config: AcpSharedServerPoolConfig
  isClosed: () => boolean
  registerReattached: (server: AcpSharedServer) => void
  remove: (server: AcpSharedServer) => void
}

const unrestorable = () =>
  new AgentSessionPreSpawnError(new Error('agent_kept_running_unrestorable'))

/** Tracks relayed shared ACP servers by relayId for warm reattach, hand-back, and chat drops. */
export class AcpKeptServers {
  private readonly byRelay = new Map<string, AcpSharedServer>()
  private readonly attaching = new Map<string, Promise<AcpSharedServer | null>>()
  private readonly handing = new Map<string, Promise<boolean>>()

  constructor(private readonly host: KeptPoolHost) {}

  noteServer(server: AcpSharedServer): void {
    if (server.relayPlacement?.relayId) {
      this.byRelay.set(server.relayPlacement.relayId, server)
    }
  }

  forget(server: AcpSharedServer): void {
    const id = server.relayPlacement?.relayId
    if (id && this.byRelay.get(id) === server) {
      this.byRelay.delete(id)
    }
  }

  holds(chatKey: string, relayId: string): boolean {
    const server = this.byRelay.get(relayId)
    return !server || server.exited || !server.keep?.endedChats.has(chatKey)
  }

  dropChat(chatKey: string, relay: KeptProviderRelay | null): void {
    if (relay) {
      this.byRelay.get(relay.info.relayId)?.keep?.dropSession(chatKey)
      return
    }
    this.byRelay.forEach((server) => server.keep?.dropSession(chatKey))
  }

  subscribe(getAll: () => Iterable<AcpSharedServer>): (() => void)[] {
    return [
      onProviderRelayQuit(() => {
        for (const s of getAll()) {
          s.keep?.settleQuit()
        }
      }),
      onAcpSharedRelayChats({
        holds: (chatKey, relayId) => this.holds(chatKey, relayId),
        dropped: (chatKey, relay) => this.dropChat(chatKey, relay)
      })
    ]
  }

  async openKept(
    sessionId: string,
    spec: AcpSharedServerSpec,
    input: AcpSharedServerOpenInput
  ): Promise<{ server: AcpSharedServer; workload: string } | null> {
    const run = acpPooledRunOf(sessionId)
    const server = run ? await this.serverFor(sessionId, run, spec, input) : null
    if (!run || !server) {
      return null
    }
    forgetListedProviderRelayChat(sessionId)
    noteProviderRelayReattachedFromLastRun(sessionId)
    return { server, workload: run.workload }
  }

  async waitForPending(): Promise<void> {
    while (this.attaching.size > 0 || this.handing.size > 0) {
      await Promise.allSettled([...this.attaching.values(), ...this.handing.values()])
    }
  }

  async serverFor(
    sessionId: string,
    run: AcpPooledRun,
    spec: AcpSharedServerSpec,
    input: AcpSharedServerOpenInput
  ): Promise<AcpSharedServer | null> {
    await this.handing.get(run.relayId)
    const live = this.resolveAttached(sessionId, run.relayId)
    if (live !== undefined) {
      return live
    }
    const existing = this.attaching.get(run.relayId)
    if (existing) {
      return this.awaitPendingAttach(existing, sessionId)
    }
    const relay = await acpPooledRunGate(sessionId)
    if (!relay) {
      return null
    }
    const afterGate = this.resolveAttached(sessionId, run.relayId)
    if (afterGate !== undefined) {
      return afterGate
    }
    const raced = this.attaching.get(run.relayId)
    if (raced) {
      return this.awaitPendingAttach(raced, sessionId)
    }
    if (this.host.isClosed()) {
      throw new AcpConnectionClosedError('ACP shared server pool is closed')
    }
    const pending = this.reattachServer(sessionId, spec, relay, run, input).finally(() => {
      if (this.attaching.get(run.relayId) === pending) {
        this.attaching.delete(run.relayId)
      }
    })
    this.attaching.set(run.relayId, pending)
    return await pending
  }

  private async awaitPendingAttach(
    pending: Promise<AcpSharedServer | null>,
    sessionId: string
  ): Promise<AcpSharedServer> {
    const server = (await pending) ?? undefined
    if (server && !server.exited && server.keep?.hasKeptSession(sessionId)) {
      return server
    }
    throw unrestorable()
  }

  onIdle(server: AcpSharedServer, stop: () => void): void {
    if (server.keep?.hasUnclaimedSessions()) {
      void this.handBack(server).then((handed) =>
        handed ? server.detachAfterHandBack() : !server.exited && stop()
      )
    } else {
      stop()
    }
  }

  handBack(server: AcpSharedServer): Promise<boolean> {
    const relayId = server.relayPlacement?.relayId
    if (!server.keep || !relayId) {
      return Promise.resolve(false)
    }
    this.host.remove(server)
    this.forget(server)
    const handing = server.keep.handToDaemon()
    this.handing.set(relayId, handing)
    void handing.finally(() => {
      if (this.handing.get(relayId) === handing) {
        this.handing.delete(relayId)
      }
    })
    return handing
  }

  private resolveAttached(sessionId: string, relayId: string): AcpSharedServer | null | undefined {
    const server = this.byRelay.get(relayId)
    if (!server || server.exited) {
      return undefined
    }
    if (server.keep?.endedChats.has(sessionId)) {
      return null
    }
    if (server.keep?.hasKeptSession(sessionId)) {
      return server
    }
    throw unrestorable()
  }

  private async reattachServer(
    sessionId: string,
    spec: AcpSharedServerSpec,
    relay: KeptProviderRelay,
    run: AcpPooledRun,
    input: AcpSharedServerOpenInput
  ): Promise<AcpSharedServer | null> {
    const poolKey = createHash('sha256')
      .update(acpCredentialStoreKey(spec.launch, input.credentialStoreKey))
      .digest('hex')
    const folder = await adoptAcpKeptTempFolderForRelay({
      dataDirectory: input.dataDirectory,
      agent: input.agent,
      poolKey,
      relayId: relay.info.relayId,
      attemptId: acpSharedRelayAttemptId(relay.info.chatKey, input.agent),
      daemonInstance: run.daemon.instance,
      logger: input.logger
    })
    const savedState = folder ? await loadAcpSharedServerKeepState(folder.path) : null
    if (this.host.isClosed()) {
      await folder?.removeIfProvenExited(false).catch(() => undefined)
      throw new AcpConnectionClosedError('ACP shared server pool is closed')
    }
    if (!folder || !savedState?.sessions[sessionId]) {
      input.logger?.warn('a kept shared ACP server cannot restore its chat', {
        scope: 'acp-kept-unrestorable',
        sessionId,
        relayId: relay.info.relayId,
        agent: input.agent
      })
      if (!savedState && folder) {
        const proven = await proveKeptAcpAttemptExited(folder.currentOwner(), {
          requestClose: true
        }).catch(() => false)
        await folder.removeIfProvenExited(proven).catch(() => undefined)
      } else if (!savedState) {
        await relay.channel.close(relay.info.relayId).catch(() => undefined)
      } else if (folder) {
        await folder.removeIfProvenExited(false).catch(() => undefined)
      }
      throw unrestorable()
    }
    let reattached
    try {
      reattached = await reattachRelayedSharedServerProcess({
        relay,
        folder,
        agent: input.agent,
        daemon: run.daemon
      })
    } catch (error) {
      await folder.removeIfProvenExited(false).catch(() => undefined)
      throw error
    }
    if (this.host.isClosed() || !reattached.relay.child.initializeLine) {
      await reattached.managed.close().catch(() => undefined)
      throw this.host.isClosed()
        ? new AcpConnectionClosedError('ACP shared server pool is closed')
        : unrestorable()
    }
    const { accountKey: _callerAccount, loginRevision: _callerRev, ...baseSpec } = spec
    const server = new AcpSharedServer(
      {
        ...baseSpec,
        key: savedState.specKey,
        ...(savedState.accountKey === undefined ? {} : { accountKey: savedState.accountKey })
      },
      buildPooledSharedServerConfig(this.host.config, input, undefined, {
        onFreed: this.host.onFreed,
        onRetired: this.host.onRetired,
        onStopping: this.host.onStopping,
        managed: reattached.managed,
        relayPlacement: reattached.placement,
        relay: reattached.relay,
        savedState
      })
    )
    input.launchGate?.retain(server)
    input.onServerSpawned?.(server)
    this.noteServer(server)
    this.host.registerReattached(server)
    return server
  }
}
