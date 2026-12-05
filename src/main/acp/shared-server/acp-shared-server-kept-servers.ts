import { createHash } from 'node:crypto'
import type { AgentSessionRunDaemon } from '../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError,
  keptProviderRelay,
  launchRelayedProviderProcess,
  onProviderRelayQuit,
  providerRelayQuitting,
  registerReattachableProviderRelayAgent,
  type KeptProviderRelay
} from '../../provider-relay/app-provider-relays'
import { providerRelayRebinding } from '../../provider-relay/provider-relay-kept-rebind'
import { noteProviderRelayReattachedFromLastRun } from '../../provider-relay/provider-relay-launch-inventory'
import { providerRelayPlacedRunOf } from '../../provider-relay/provider-relay-placed-records'
import { providerRelayRunGate } from '../../provider-relay/provider-relay-run-liveness'
import { claimProviderRelayLaunch } from '../../provider-relay/provider-relay-shared-agents'
import { isJsonRpcAnswerAbove } from '../../provider-relay/relayed-json-rpc-lines'
import { readProcessStartTimeMs } from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { acpSharedRelayAttemptId, adoptAcpKeptTempFolderForRelay, type AcpKeptTempFolder } from '../launch/acp-kept-temp-folders'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import { AcpSharedServer } from './acp-shared-server'
import { createSharedRelayLaunchKeep, parseKeptSharedServer } from './acp-shared-server-kept-state'
import { acpCredentialStoreKey, buildPooledSharedServerConfig, type AcpSharedServerSpec } from './acp-shared-server-key'
import { acpSharedRelayAgent, withRelayExitProof } from './acp-shared-server-relay'
import type { AcpSharedServerPoolConfig } from './acp-shared-server-start'
import type { AcpSharedServerConfig, AcpSharedServerOpenInput } from './acp-shared-server-types'

type SharedRelayChatListener = {
  holds: (chatKey: string, relayId: string) => boolean
  dropped: (chatKey: string, relay: KeptProviderRelay | null) => void
}
const sharedChatListeners = new Set<SharedRelayChatListener>()

registerReattachableProviderRelayAgent(acpSharedRelayAgent('antigravity'), {
  opensEnded: true,
  provider: 'antigravity',
  shared: {
    dropped: (chatKey, relay) => sharedChatListeners.forEach((l) => l.dropped(chatKey, relay)),
    holds: (chatKey, relayId) => [...sharedChatListeners].every((l) => l.holds(chatKey, relayId))
  }
})

export type AcpPooledRun = { relayId: string; daemon: AgentSessionRunDaemon; workload: string }

export function acpPooledRunOf(sessionId: string): AcpPooledRun | null {
  const run = providerRelayPlacedRunOf(sessionId)
  const workload = run?.placement.workload
  return run && workload ? { relayId: run.placement.relayId, daemon: run.placement.daemon, workload } : null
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

const unrestorable = () => new AgentSessionPreSpawnError(new Error('agent_kept_running_unrestorable'))
const goneError = () => new AgentSessionPreSpawnError(new Error('agent_kept_running_gone'))

async function reattachRelayedServer(
  relay: KeptProviderRelay,
  folder: AcpKeptTempFolder,
  agent: string,
  daemon: AgentSessionRunDaemon,
  specKey: string
) {
  const chatKey = relay.info.chatKey
  const keep = createSharedRelayLaunchKeep(agent, specKey)
  let floor = Number.POSITIVE_INFINITY
  const releaseClaim = claimProviderRelayLaunch(chatKey)
  let attached
  try {
    attached = await launchRelayedProviderProcess(
      { command: '', args: [], cwd: '', env: {} },
      {
        chatKey,
        attach: relay,
        markers: keep.markers,
        keep: keep.keep,
        servesManyFolders: true,
        durable: keep.durable,
        passWhileHeld: (line) => isJsonRpcAnswerAbove(line, floor)
      }
    )
  } catch (error) {
    releaseClaim()
    throw error
  }
  if (!attached) {
    releaseClaim()
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  floor = attached.child.attachResult?.maxClientRequestId ?? 0
  const startedAtMs =
    folder.currentOwner().agentProcess?.startedAtMs ??
    (await readProcessStartTimeMs(attached.child.pid).catch(() => null))
  return {
    managed: withRelayExitProof(attached.managed, attached.child, folder, attached.child.noteOwnerExited, releaseClaim),
    placement: {
      kind: 'relayed' as const,
      relayId: relay.info.relayId,
      daemon,
      ...(startedAtMs !== null ? { agentStartTimeMs: startedAtMs } : {})
    },
    relay: keep.bind(chatKey, relay.info.relayId, attached.child, true)
  }
}

type KeptPoolHost = Pick<AcpSharedServerConfig, 'onFreed' | 'onRetired' | 'onStopping'> & {
  config: AcpSharedServerPoolConfig
  isClosed: () => boolean
  registerReattached: (server: AcpSharedServer) => void
  remove: (server: AcpSharedServer) => void
}

/** Port of CodexKeptServers: tracks relayed shared ACP servers by relayId for warm reattach and hand-back. */
export class AcpKeptServers {
  private readonly byRelay = new Map<string, AcpSharedServer>()
  private readonly attaching = new Map<string, Promise<AcpSharedServer | null>>()
  private readonly handing = new Map<string, Promise<boolean>>()

  constructor(private readonly host: KeptPoolHost) {}

  noteServer = (s: AcpSharedServer): void => void (s.relayPlacement?.relayId && this.byRelay.set(s.relayPlacement.relayId, s))
  forget = (s: AcpSharedServer): void => {
    const id = s.relayPlacement?.relayId
    if (id && this.byRelay.get(id) === s) {
      this.byRelay.delete(id)
    }
  }
  holds = (chatKey: string, relayId: string): boolean => {
    const server = this.byRelay.get(relayId)
    return !server || server.exited || !server.keep?.endedChats.has(chatKey)
  }
  dropChat = (chatKey: string, relay: KeptProviderRelay | null): void => {
    if (relay) {
      this.byRelay.get(relay.info.relayId)?.keep?.dropSession(chatKey)
    } else {
      this.byRelay.forEach((s) => s.keep?.dropSession(chatKey))
    }
  }

  subscribe(getAll: () => Iterable<AcpSharedServer>): (() => void)[] {
    const listener: SharedRelayChatListener = { holds: this.holds, dropped: this.dropChat }
    sharedChatListeners.add(listener)
    return [
      onProviderRelayQuit(() => [...getAll()].forEach((s) => s.keep?.settleQuit())),
      () => void sharedChatListeners.delete(listener)
    ]
  }

  closeServer = (server: AcpSharedServer): Promise<boolean> =>
    providerRelayQuitting() && server.keep ? server.keep.handOffAllAtQuit() : server.close()

  async openKept(
    sessionId: string,
    spec: AcpSharedServerSpec,
    input: AcpSharedServerOpenInput
  ): Promise<{ server: AcpSharedServer; workload: string } | null> {
    const run = acpPooledRunOf(sessionId)
    if (!run) {
      if (input.kept === 'only') {
        throw goneError()
      }
      return null
    }
    await this.handing.get(run.relayId)
    let server = this.resolveAttached(sessionId, input.resumeSessionId, run.relayId)
    if (server === null) {
      if (input.kept === 'only') {
        throw goneError()
      }
      return null
    }
    if (!server) {
      const existing = this.attaching.get(run.relayId)
      if (existing) {
        server = await this.awaitAttach(existing, input.resumeSessionId)
      } else {
        const relay = await acpPooledRunGate(sessionId)
        if (!relay) {
          if (input.kept === 'only') {
            throw goneError()
          }
          return null
        }
        const pending = this.reattachServer(spec, relay, run, input).finally(() => {
          if (this.attaching.get(run.relayId) === pending) {
            this.attaching.delete(run.relayId)
          }
        })
        this.attaching.set(run.relayId, pending)
        server = await this.awaitAttach(pending, input.resumeSessionId)
      }
    }
    noteProviderRelayReattachedFromLastRun(sessionId)
    return { server, workload: run.workload }
  }

  onIdle(server: AcpSharedServer, stop: () => void): void {
    if (server.keep?.hasUnclaimedSessions()) {
      void this.handBack(server).then((handed) =>
        handed ? server.keep?.detachAfterHandBack() : !server.exited && stop()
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
    void handing.finally(() => this.handing.get(relayId) === handing && this.handing.delete(relayId))
    return handing
  }

  private resolveAttached(chatId: string, sid: string | undefined, relayId: string): AcpSharedServer | null | undefined {
    const server = this.byRelay.get(relayId)
    if (!server || server.exited) {
      return undefined
    }
    if (server.keep?.endedChats.has(chatId)) {
      return null
    }
    if (server.keep?.hasKeptSession(sid)) {
      return server
    }
    throw unrestorable()
  }

  private async awaitAttach(pending: Promise<AcpSharedServer | null>, sid: string | undefined): Promise<AcpSharedServer> {
    const server = (await pending) ?? undefined
    if (server && !server.exited && server.keep?.hasKeptSession(sid)) {
      return server
    }
    throw unrestorable()
  }

  private async reattachServer(
    spec: AcpSharedServerSpec,
    relay: KeptProviderRelay,
    run: AcpPooledRun,
    input: AcpSharedServerOpenInput
  ): Promise<AcpSharedServer | null> {
    const poolKey = createHash('sha256').update(acpCredentialStoreKey(spec.launch, input.credentialStoreKey)).digest('hex')
    const folder = await adoptAcpKeptTempFolderForRelay({
      dataDirectory: input.dataDirectory,
      agent: input.agent,
      poolKey,
      relayId: relay.info.relayId,
      attemptId: acpSharedRelayAttemptId(relay.info.chatKey, input.agent),
      daemonInstance: run.daemon.instance,
      logger: input.logger
    })
    if (this.host.isClosed()) {
      await folder?.removeIfProvenExited(false).catch(() => undefined)
      throw new AcpConnectionClosedError('ACP shared server pool is closed')
    }
    if (!folder) {
      await relay.channel.close(relay.info.relayId).catch(() => undefined)
      throw unrestorable()
    }
    let reattached
    try {
      reattached = await reattachRelayedServer(relay, folder, input.agent, run.daemon, spec.key)
    } catch (error) {
      await folder.removeIfProvenExited(false).catch(() => undefined)
      throw error
    }
    const parsed = parseKeptSharedServer(reattached.relay.child)
    if (this.host.isClosed() || !parsed.initialize || parsed.sessions.size === 0) {
      await reattached.managed.close().catch(() => undefined)
      throw this.host.isClosed() ? new AcpConnectionClosedError('ACP shared server pool is closed') : unrestorable()
    }
    const ownerAccount = folder.currentOwner().accountKey
    const { accountKey: _callerAccount, loginRevision: _callerRev, ...baseSpec } = spec
    const server = new AcpSharedServer(
      { ...baseSpec, key: parsed.specKey ?? spec.key, ...(ownerAccount === undefined ? {} : { accountKey: ownerAccount }) },
      buildPooledSharedServerConfig(this.host.config, input, undefined, {
        onFreed: this.host.onFreed,
        onRetired: this.host.onRetired,
        onStopping: this.host.onStopping,
        managed: reattached.managed,
        relayPlacement: reattached.placement,
        relay: reattached.relay,
        parsedKeep: parsed
      })
    )
    input.launchGate?.retain(server)
    input.onServerSpawned?.(server)
    this.noteServer(server)
    this.host.registerReattached(server)
    return server
  }
}
