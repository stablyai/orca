import { setProviderRelayRunPlacement } from '../../provider-relay/app-provider-relays'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import {
  launchProviderRelayFrontPin,
  refuseUnrelayedFront
} from '../../provider-relay/provider-relay-front-pins'
import {
  buildPooledSharedServerConfig,
  withSharedServerTempDirectory,
  type AcpSharedServerSpec
} from './acp-shared-server-key'
import { AcpSharedServer } from './acp-shared-server'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import { launchRelayedSharedServerProcess } from './acp-shared-server-relay'
import type {
  AcpSharedServerConfig,
  AcpSharedServerOpenInput,
  AcpSharedServerProcess
} from './acp-shared-server-types'

export type AcpSharedServerPoolConfig = Pick<
  AcpSharedServerConfig,
  'handshakeTimeoutMs' | 'sessionCloseTimeoutMs' | 'spawnProcess'
> & {
  idleStopMs?: number
  relayOwnership?: boolean
}

export const antigravityRelayOwnershipEnabled = (agent: string): boolean => agent === 'antigravity'

export function checkSharedRelayFrontPin(
  relayOwnership: boolean | undefined,
  input: Pick<AcpSharedServerOpenInput, 'sessionId' | 'launch'>
): void {
  if (relayOwnership && input.sessionId) {
    const chat = { chatKey: input.sessionId }
    refuseUnrelayedFront(chat, launchProviderRelayFrontPin(chat, input.launch.env), null)
  }
}

export function attachSharedServerLease(
  server: AcpSharedServer,
  input: Pick<AcpSharedServerOpenInput, 'options' | 'sessionId' | 'keepable'>,
  keptWorkload?: string
): AcpSharedServerLease {
  const keepable = input.keepable !== false || keptWorkload !== undefined
  const lease = server.attachLease(input.options, {
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    keepable,
    ...(keptWorkload ? { keptWorkload } : {})
  })
  if (input.sessionId && server.relayPlacement && lease.leaseId && keepable) {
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
    onUnproven?: (managed: AcpSharedServerProcess) => void
  }
): Promise<AcpSharedServer | null> {
  const { dataDirectory, agent, logger } = input
  const { isClosed, register, onUnproven, ...serverHooks } = hooks
  const assertActive = (): boolean => {
    if (isClosed()) {
      throw new AcpConnectionClosedError('ACP shared server pool is closed')
    }
    if (state.waiters <= 0) {
      throw new AcpConnectionClosedError('ACP shared server open aborted')
    }
    return !state.retired
  }
  const relay =
    input.privateTempDirectory &&
    !config.spawnProcess &&
    config.relayOwnership &&
    input.keepable !== false
      ? await launchRelayedSharedServerProcess({
          ...input,
          launch: spec.launch,
          accountKey: spec.accountKey,
          isCanceled: () => isClosed() || state.waiters <= 0 || state.retired
        })
      : null
  if (relay?.kind === 'canceled') {
    if (relay.unproven) {
      onUnproven?.(relay.unproven)
    }
    assertActive()
    return null
  }
  const relayed = relay?.kind === 'relayed' ? relay : null
  const temp =
    !relayed && input.privateTempDirectory && !config.spawnProcess
      ? await withSharedServerTempDirectory(spec.launch, dataDirectory, agent, logger)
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
      buildPooledSharedServerConfig(config, input, temp?.cleanupTemp, {
        ...serverHooks,
        ...(relayed && {
          managed: relayed.managed,
          relayPlacement: relayed.placement,
          relay: relayed.relay
        })
      })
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
