import { stat } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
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

export const antigravityRelayOwnershipEnabled = (agent: string): boolean =>
  agent === 'antigravity' &&
  Boolean(process.env.ORCA_E2E_USER_DATA_DIR) &&
  process.env.ORCA_E2E_AGY_RELAY_OWNERSHIP === '1'

export function checkSharedRelayFrontPin(
  relayOwnership: boolean | undefined,
  input: Pick<AcpSharedServerOpenInput, 'sessionId' | 'launch'>
): void {
  if (relayOwnership && input.sessionId) {
    const chat = { chatKey: input.sessionId }
    refuseUnrelayedFront(chat, launchProviderRelayFrontPin(chat, input.launch.env), null)
  }
}

/** Shared ACP servers spawn in a neutral folder instead of the chat's cwd, so check the chat's
 *  folder before starting or reusing a server. Only definitive absence blames the folder. */
export async function assertSharedServerLaunchFolder(cwd: string | undefined): Promise<void> {
  if (!cwd) {
    return
  }
  try {
    if ((await stat(cwd)).isDirectory()) {
      return
    }
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      return
    }
  }
  throw new AgentSessionPreSpawnError(
    new Error(`the folder this chat ran in no longer exists: ${cwd}`),
    { reason: 'launchFolderMissing' }
  )
}

export function attachSharedServerLease(
  server: AcpSharedServer,
  input: Pick<AcpSharedServerOpenInput, 'options' | 'sessionId'>
): AcpSharedServerLease {
  const lease = server.attachLease(input.options)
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
    managedTemp && config.relayOwnership
      ? await launchRelayedSharedServerProcess({
          ...input,
          launch: spec.launch,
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
      buildPooledSharedServerConfig(config, input, temp?.cleanupTemp, {
        ...serverHooks,
        ...(relayed && { managed: relayed.managed, relayPlacement: relayed.placement })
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
