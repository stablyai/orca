import {
  KeptProviderRelayUnreachableError,
  providerRelayRouteInstalled,
  setProviderRelayRunPlacement,
  type KeptProviderRelay
} from '../../provider-relay/app-provider-relays'
import type { PooledRelayRun } from '../../provider-relay/provider-relay-pooled-runs'
import {
  launchProviderRelayFrontPin,
  refuseUnrelayedFront
} from '../../provider-relay/provider-relay-front-pins'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { acpKeptAgent } from '../process/acp-kept-agent-state'
import type { AcpKeptSession } from '../process/acp-kept-session'
import { acpSpecRelays } from '../process/acp-relay-work-markers'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import {
  buildPooledSharedServerConfig,
  resolveSharedServerOpenSpec,
  withSharedServerTempDirectory,
  type AcpSharedServerSpec
} from './acp-shared-server-key'
import { AcpSharedServer } from './acp-shared-server'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import { launchRelayedSharedServerProcess } from './acp-shared-server-relay'
import type {
  AcpSharedServerConfig,
  AcpSharedServerOpenInput,
  AcpUnprovenRelayOwner
} from './acp-shared-server-types'

export type AcpSharedServerPoolConfig = Pick<
  AcpSharedServerConfig,
  'handshakeTimeoutMs' | 'sessionCloseTimeoutMs' | 'spawnProcess'
> & { idleStopMs?: number; relayOwnership?: boolean | (() => boolean) }

export const antigravityRelayOwnershipEnabled = (agent: string): boolean =>
  agent === 'antigravity' && process.platform !== 'win32' && providerRelayRouteInstalled()

export const acpSpecUsesRelay = (spec: AcpLaunchSpec): boolean =>
  acpSpecRelays(spec) ||
  (Boolean(spec.sharedServer) && antigravityRelayOwnershipEnabled(spec.agent))

export const isRelayOwnershipEnabled = (
  relayOwnership: AcpSharedServerPoolConfig['relayOwnership']
): boolean => (typeof relayOwnership === 'function' ? relayOwnership() : Boolean(relayOwnership))

export function checkSharedRelayFrontPin(
  relayOwnership: AcpSharedServerPoolConfig['relayOwnership'],
  input: Pick<AcpSharedServerOpenInput, 'sessionId' | 'launch'>
): void {
  if (isRelayOwnershipEnabled(relayOwnership) && input.sessionId) {
    const chat = { chatKey: input.sessionId }
    refuseUnrelayedFront(chat, launchProviderRelayFrontPin(chat, input.launch.env), null)
  }
}

export function attachSharedServerLease(
  server: AcpSharedServer,
  input: Pick<AcpSharedServerOpenInput, 'options' | 'sessionId' | 'resumeSessionId'>,
  kept?: { keptSession: AcpKeptSession; workload: string; restored: boolean }
): AcpSharedServerLease {
  const lease = server.attachLease(input.options, {
    sessionId: input.sessionId,
    ...(kept
      ? {
          kept: kept.keptSession,
          workload: kept.workload,
          restored: kept.restored,
          claimedSessionId: input.resumeSessionId
        }
      : {})
  })
  if (input.sessionId && server.relayPlacement && lease.leaseId) {
    setProviderRelayRunPlacement(input.sessionId, {
      ...server.relayPlacement,
      workload: lease.leaseId
    })
  }
  return lease
}

export async function startAcpSharedServer(
  spec: AcpSharedServerSpec,
  input: AcpSharedServerOpenInput,
  config: AcpSharedServerPoolConfig,
  state: { waiters: number; retired: boolean },
  hooks: Pick<AcpSharedServerConfig, 'onFreed' | 'onRetired' | 'onStopping'> & {
    isClosed: () => boolean
    register: (server: AcpSharedServer) => void
    onUnproven?: (owner: AcpUnprovenRelayOwner) => void
  }
): Promise<AcpSharedServer | null> {
  const { isClosed, register, onUnproven, ...serverHooks } = hooks
  const assertActive = (): boolean => {
    if (isClosed() || state.waiters <= 0) {
      throw new AcpConnectionClosedError(
        isClosed() ? 'ACP shared server pool is closed' : 'ACP shared server open aborted'
      )
    }
    return !state.retired
  }
  const managedTemp = input.privateTempDirectory && !config.spawnProcess
  const relay =
    managedTemp && isRelayOwnershipEnabled(config.relayOwnership)
      ? await launchRelayedSharedServerProcess({
          ...input,
          launch: spec.launch,
          accountKey: spec.accountKey,
          serverKey: spec.key,
          isCanceled: () => isClosed() || state.waiters <= 0 || state.retired,
          onUnproven
        })
      : null
  if (relay?.kind === 'canceled') {
    assertActive()
    return null
  }
  const relayed = relay?.kind === 'relayed' ? relay : null
  const temp =
    !relayed && managedTemp
      ? await withSharedServerTempDirectory(
          spec.launch,
          input.dataDirectory,
          input.agent,
          input.logger,
          input.isolatedCwd
        )
      : undefined
  let server: AcpSharedServer | undefined
  const cleanup = () =>
    server
      ? server.close().catch(() => false)
      : relayed
        ? relayed.managed.close().catch(() => null)
        : temp?.cleanupTemp().catch(() => undefined)
  try {
    if (!relayed && !assertActive()) {
      await cleanup()
      return null
    }
    server = new AcpSharedServer(
      { ...spec, launch: temp?.launch ?? spec.launch },
      {
        ...buildPooledSharedServerConfig(config, input, temp?.cleanupTemp, {
          ...serverHooks,
          ...(relayed && { managed: relayed.managed, relayPlacement: relayed.placement })
        }),
        ...(relayed ? { relay: relayed } : {})
      }
    )
    if (!relayed) {
      register(server)
    }
    input.launchGate?.retain(server)
    input.onServerSpawned?.(server)
    if (relayed) {
      relayed.adoptOwner()
      if (!assertActive()) {
        await cleanup()
        return null
      }
      register(server)
    }
    return server
  } catch (error) {
    await cleanup()
    throw error
  }
}

export async function reattachKeptSharedServer(
  target: { spec: AcpSharedServerSpec; input: AcpSharedServerOpenInput; registerInPool?: boolean },
  relay: KeptProviderRelay,
  run: PooledRelayRun,
  host: {
    isClosed: () => boolean
    register: (server: AcpSharedServer) => void
    poolConfig: AcpSharedServerPoolConfig
    serverHooks: Pick<AcpSharedServerConfig, 'onFreed' | 'onRetired' | 'onStopping'>
  }
): Promise<AcpSharedServer> {
  const { spec, input, registerInPool = true } = target
  const launched = await launchRelayedSharedServerProcess({
    ...input,
    launch: spec.launch,
    accountKey: spec.accountKey,
    attach: relay,
    placement: { kind: 'relayed', relayId: run.relayId, daemon: run.daemon },
    isCanceled: () => host.isClosed()
  })
  if (launched.kind !== 'relayed') {
    throw new KeptProviderRelayUnreachableError(input.sessionId ?? run.relayId)
  }
  const keptVersion = acpKeptAgent(launched.child)?.initialize?.agentInfo?.version
  const resolvedSpec = launched.serverKey
    ? { ...spec, key: launched.serverKey }
    : !input.version && keptVersion && input.launch.command
      ? await resolveSharedServerOpenSpec(
          { ...input, version: keptVersion },
          spec.loginRevision,
          spec.accountKey
        )
      : spec
  const server = new AcpSharedServer(resolvedSpec, {
    ...buildPooledSharedServerConfig(host.poolConfig, input, undefined, {
      ...host.serverHooks,
      managed: launched.managed,
      relayPlacement: launched.placement
    }),
    relay: launched
  })
  input.launchGate?.retain(server)
  input.onServerSpawned?.(server)
  launched.adoptOwner()
  if (registerInPool && !server.keep?.agentExited) {
    host.register(server)
  }
  return server
}
