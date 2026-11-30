import { recordEnvironmentStoreRead } from '../../../shared/remote-runtime/host-store/runtime-environment-store-read-observation'
import {
  RuntimeAgentSenderAssociations,
  type AgentSenderHandleReads
} from '../agent-senders/runtime-agent-sender-associations'
import { fingerprintOrchestrationPeer } from '../orchestration/federation/environment-transport'
import {
  RuntimeAgentOrchestrationProjection,
  type RuntimeAgentOrchestrationDependencies
} from '../orchestration/crew/runtime-agent-orchestration-projection'
import type { RuntimeConstructionServices } from './runtime-construction-services'
import { environmentStoreWriteCount } from '../../../shared/remote-runtime/host-store/runtime-environment-store-worker-client'
import type { AgentSenderPrincipal } from '../agent-senders/agent-sender-principals'

type SenderHost = Pick<
  RuntimeConstructionServices,
  'getExistingOrchestrationDb' | 'resolveOrchestrationWorkerServer'
> & {
  isOrchestrationDbStartupPending?: () => boolean
  orchestrationDbStartupOpened?: () => Promise<void>
}

export function createRuntimeAgentProjections(
  host: SenderHost,
  dependencies: RuntimeAgentOrchestrationDependencies & AgentSenderHandleReads
) {
  let historyChecked = false
  let startupRefreshQueued = false
  let peerKey: () => string | null = () => null
  let fingerprint: { key: string; value: string } | undefined
  // Pairings change only by registry writes; resolving reads several files, so not per Dispatch change.
  const principals = new Map<string, AgentSenderPrincipal | undefined>()
  let pairing = environmentStoreWriteCount()
  const senders = new RuntimeAgentSenderAssociations({
    ...dependencies,
    getDb: () => {
      const db = dependencies.getDb()
      if (db || historyChecked) {
        return db
      }
      if (host.isOrchestrationDbStartupPending?.()) {
        if (!startupRefreshQueued) {
          startupRefreshQueued = true
          void host.orchestrationDbStartupOpened?.().then(
            () => {
              senders.build()
            },
            () => {}
          )
        }
        return null
      }
      historyChecked = true
      try {
        return host.getExistingOrchestrationDb()
      } catch (error) {
        // Display bookkeeping must not surface an open failure; orchestration's own use reports it.
        console.warn('[runtime] Sender identity history unavailable', error)
        return null
      }
    },
    // Every sender refresh reads it; hash only when the key changes.
    peerFingerprint: () => {
      const key = peerKey()
      if (!key) {
        return undefined
      }
      if (fingerprint?.key !== key) {
        fingerprint = { key, value: fingerprintOrchestrationPeer(key) }
      }
      return fingerprint.value
    },
    pairingGeneration: environmentStoreWriteCount,
    principal: async (environmentId) => {
      if (pairing !== environmentStoreWriteCount()) {
        pairing = environmentStoreWriteCount()
        principals.clear()
      }
      if (!principals.has(environmentId)) {
        const generation = pairing
        const principal = await resolvePrincipal(host, environmentId)
        if (environmentStoreWriteCount() !== generation || pairing !== generation) {
          return principal
        }
        principals.set(environmentId, principal)
      }
      recordEnvironmentStoreRead(pairing)
      return principals.get(environmentId)
    }
  })
  return {
    orchestration: new RuntimeAgentOrchestrationProjection(dependencies),
    senders,
    /** The RPC server owns the pairing key clients authenticate this host by. */
    setPeerKey: (read: () => string | null) => {
      peerKey = read
    }
  }
}

async function resolvePrincipal(
  host: SenderHost,
  environmentId: string
): Promise<AgentSenderPrincipal | undefined> {
  try {
    const { peerFingerprint, homePeerFingerprint } =
      await host.resolveOrchestrationWorkerServer(environmentId)
    return homePeerFingerprint ? { peerFingerprint, homePeerFingerprint } : undefined
  } catch {
    return undefined
  }
}
