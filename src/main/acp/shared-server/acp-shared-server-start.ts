import { setProviderRelayRunPlacement } from '../../provider-relay/app-provider-relays'
import {
  launchProviderRelayFrontPin,
  refuseUnrelayedFront
} from '../../provider-relay/provider-relay-front-pins'
import { AcpConnectionClosedError } from '../transport/acp-errors'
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
  AcpUnprovenRelayOwner
} from './acp-shared-server-types'

export type AcpSharedServerPoolConfig = Pick<
  AcpSharedServerConfig,
  'handshakeTimeoutMs' | 'sessionCloseTimeoutMs' | 'spawnProcess'
> & { idleStopMs?: number; relayOwnership?: boolean }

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
  input: Pick<
    AcpSharedServerOpenInput,
    'options' | 'sessionId' | 'resumeSessionId' | 'appBound' | 'movedBeforeResume'
  >,
  keptRun?: { workload: string; specKey: string }
): AcpSharedServerLease {
  const keepable = !input.appBound
  const freshOwed = Boolean(
    keptRun && (input.appBound || input.movedBeforeResume || keptRun.specKey !== server.spec.key)
  )
  const lease = server.attachLease(input.options, {
    chatKey: input.sessionId,
    keepable,
    workload: keptRun?.workload,
    keptProviderSessionId: keptRun ? input.resumeSessionId : undefined,
    freshOwed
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
    managedTemp && config.relayOwnership
      ? await launchRelayedSharedServerProcess({
          ...input,
          launch: spec.launch,
          specKey: spec.key,
          accountKey: spec.accountKey,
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
          input.logger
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
