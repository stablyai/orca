import { createHash, randomUUID } from 'node:crypto'
import type { AgentSessionRunPlacementLaunch } from '../../../shared/agent-session/lifecycle/agent-session-run-placement'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type {
  ManagedProviderProcess,
  ProviderProcessExit
} from '../../provider-process/managed-provider-process'
import type { ProviderProcessCloseResult } from '../../provider-process/provider-process-close'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import {
  launchRelayedProviderProcess,
  takeProviderRelayRunPlacement
} from '../../provider-relay/app-provider-relays'
import { KeptProviderRelayUnreachableError } from '../../provider-relay/provider-relay-kept-rebind'
import { claimProviderRelayLaunch } from '../../provider-relay/provider-relay-shared-agents'
import { readProcessStartTimeMs } from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import type { AcpLaunchGate } from '../launch/acp-launch-gate'
import {
  acpKeptTempRoot,
  acpKeptTempRootHasHeld,
  acpSharedRelayChatKeyForAttempt,
  reserveAcpKeptTempFolder,
  type AcpKeptTempFolder
} from '../launch/acp-kept-temp-folders'
import { proveKeptAcpAttemptExited, sweepAcpKeptTempRoot } from '../launch/acp-kept-temp-sweep'
import { acpRelayWorkMarkers } from '../process/acp-relay-work-markers'
import { acpCredentialStoreKey } from './acp-shared-server-key'
import type { AcpSharedServerProcess, AcpUnprovenRelayOwner } from './acp-shared-server-types'

type AcpSharedServerRelayPlacement = Extract<AgentSessionRunPlacementLaunch, { kind: 'relayed' }>
type AcpSharedServerRelayedLaunchResult =
  | { kind: 'fallback' }
  | { kind: 'canceled' }
  | {
      kind: 'relayed'
      managed: AcpSharedServerProcess
      placement: AcpSharedServerRelayPlacement
      adoptOwner: () => void
    }

class PreSpawnCanceledError extends Error {}
class PreSpawnRefusedError extends Error {}

export const acpSharedRelayAgent = (agent: string): string => `acp-shared:${agent}`

export async function launchRelayedSharedServerProcess(input: {
  launch: ProviderProcessLaunch
  dataDirectory: string
  agent: string
  accountKey?: string
  credentialStoreKey?: string
  launchGate?: AcpLaunchGate
  logger?: StructuredAgentSessionLogger
  isCanceled: () => boolean
  onUnproven?: (owner: AcpUnprovenRelayOwner) => void
}): Promise<AcpSharedServerRelayedLaunchResult> {
  const poolKey = createHash('sha256')
    .update(acpCredentialStoreKey(input.launch, input.credentialStoreKey))
    .digest('hex')
  const root = await acpKeptTempRoot(input.dataDirectory, input.agent, poolKey)
  const attemptId = randomUUID()
  const chatKey = acpSharedRelayChatKeyForAttempt(input.agent, attemptId)
  let preserved = 0
  for await (const batch of sweepAcpKeptTempRoot(root, { logger: input.logger })) {
    preserved += batch.preserved
  }
  if (preserved > 0) {
    throw new KeptProviderRelayUnreachableError(chatKey)
  }

  let folder: AcpKeptTempFolder | undefined
  const launchFinished = Promise.withResolvers<void>()
  const ownerListeners = new Set<() => void>()
  let [ownerSettled, pendingCanceled] = [false, false]
  let adoptedManaged: AcpSharedServerProcess | null = null
  const settleOwner = (): void => {
    if (!ownerSettled) {
      ownerSettled = true
      ownerListeners.forEach((listener) => listener())
      ownerListeners.clear()
    }
  }
  const recordOwnerProcess = async (relayId: string, pid: number): Promise<number | null> => {
    const startedAtMs = await readProcessStartTimeMs(pid).catch(() => null)
    const patch = {
      relayId,
      observedAtMs: performance.timeOrigin + performance.now(),
      agentProcess: { pid, startedAtMs }
    }
    await folder?.updateOwner(patch).catch((error: unknown) =>
      input.logger?.warn('ACP kept temp owner update failed after spawn', {
        scope: 'acp-kept-temp',
        path: folder?.path,
        error
      })
    )
    return startedAtMs
  }
  const pendingOwner: AcpUnprovenRelayOwner = {
    onExit: (listener) => (ownerSettled ? listener() : void ownerListeners.add(listener)),
    close: async () => {
      pendingCanceled = true
      await launchFinished.promise
      if (ownerSettled) {
        return true
      }
      if (adoptedManaged) {
        return (await adoptedManaged.close().catch(() => null))?.root === 'exited'
      }
      if (!folder) {
        settleOwner()
        return true
      }
      const proven = await proveKeptAcpAttemptExited(folder.currentOwner(), {
        requestClose: true,
        onDiscovered: async (relayId, pid) => void (await recordOwnerProcess(relayId, pid))
      }).catch(() => false)
      if (!proven) {
        return false
      }
      await folder.removeIfProvenExited(true)
      settleOwner()
      return true
    }
  }
  const retainPendingOwner = (): void => input.launchGate?.retain(pendingOwner)

  let serverStartTimeMs: number | null = null
  const releaseClaim = claimProviderRelayLaunch(chatKey)
  const finishUnanswered = (): void => {
    if (folder) {
      folder.holdUntilSwept(settleOwner)
      input.onUnproven?.(pendingOwner)
    } else {
      settleOwner()
    }
    launchFinished.resolve()
  }
  const finishUnused = async (): Promise<void> => {
    releaseClaim()
    await folder?.removeUnused()
    settleOwner()
    launchFinished.resolve()
  }
  let relayed
  try {
    relayed = await launchRelayedProviderProcess(input.launch, {
      chatKey,
      markers: { ...acpRelayWorkMarkers(input.agent), agent: acpSharedRelayAgent(input.agent) },
      only: 'spawn',
      servesManyFolders: true,
      durable: async () => true,
      beforeSpawn: async (spec, _daemon, client) => {
        if (input.isCanceled() || pendingCanceled) {
          throw new PreSpawnCanceledError()
        }
        if (acpKeptTempRootHasHeld(root)) {
          throw new PreSpawnRefusedError()
        }
        const reserved = await reserveAcpKeptTempFolder(client, { ...input, poolKey, attemptId })
        if (!reserved) {
          return null
        }
        folder = reserved.folder
        retainPendingOwner()
        if (input.isCanceled() || pendingCanceled) {
          throw new PreSpawnCanceledError()
        }
        // Recheck synchronously after the last await before spawn in case a sibling became held.
        if (acpKeptTempRootHasHeld(root)) {
          throw new PreSpawnRefusedError()
        }
        const { path } = reserved.folder
        return {
          ...spec,
          spawnFence: reserved.spawnFence,
          env: { ...spec.env, TMPDIR: path, TEMP: path, TMP: path }
        }
      },
      recordSpawn: async (relayId, pid) => {
        serverStartTimeMs = await recordOwnerProcess(relayId, pid)
      }
    })
  } catch (error) {
    if (error instanceof PreSpawnCanceledError) {
      await finishUnused()
      return { kind: 'canceled' }
    }
    if (error instanceof PreSpawnRefusedError) {
      await finishUnused()
      throw new KeptProviderRelayUnreachableError(chatKey)
    }
    releaseClaim()
    finishUnanswered()
    throw error
  }
  if (!relayed) {
    await finishUnused()
    return { kind: 'fallback' }
  }
  const placement = takeProviderRelayRunPlacement(chatKey)
  if (!folder || placement.kind !== 'relayed') {
    releaseClaim()
    await relayed.managed.close().catch(() => undefined)
    finishUnanswered()
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  relayed.child.releaseOutput()
  const managed = withRelayExitProof(
    relayed.managed,
    folder,
    relayed.child.noteOwnerExited,
    releaseClaim
  )
  adoptedManaged = managed
  if (pendingCanceled || input.isCanceled()) {
    const result = await managed.close().catch(() => null)
    const exited = result?.root === 'exited' || managed.rootVerdict === 'exited'
    if (exited) {
      settleOwner()
    } else {
      managed.onExit(settleOwner)
      input.onUnproven?.(pendingOwner)
    }
    launchFinished.resolve()
    return { kind: 'canceled' }
  }
  managed.onExit(settleOwner)
  launchFinished.resolve()
  const placementWithStart =
    serverStartTimeMs !== null ? { ...placement, agentStartTimeMs: serverStartTimeMs } : placement
  return { kind: 'relayed', managed, placement: placementWithStart, adoptOwner: settleOwner }
}

function withRelayExitProof(
  managed: ManagedProviderProcess,
  folder: AcpKeptTempFolder,
  noteOwnerExited: () => void,
  releaseClaim: () => void
): AcpSharedServerProcess {
  let observed: ProviderProcessExit | null = null
  let closeResult: ProviderProcessCloseResult | null = null
  const listeners = new Set<(exit: ProviderProcessExit) => void>()
  const acceptExit = (): true => {
    if (!observed) {
      observed = managed.exitStatus ?? {
        code: null,
        signal: null,
        processless: false,
        outcomeLost: true as const
      }
      releaseClaim()
      noteOwnerExited()
      void folder.removeIfProvenExited(true)
      listeners.forEach((listener) => listener(observed!))
      listeners.clear()
    }
    return true
  }
  const proveExit = (requestClose: boolean) =>
    proveKeptAcpAttemptExited(folder.currentOwner(), {
      requestClose,
      ...(requestClose ? { closeWaitMs: 15_000 } : {})
    }).then((proven) => (proven ? acceptExit() : false))
  managed.onExit(() => {
    if (observed) {
      return
    }
    releaseClaim()
    void proveExit(false)
      .catch(() => false)
      .then((proven) => !proven && !observed && folder.holdUntilSwept(() => void acceptExit()))
  })
  return {
    ...managed,
    get rootVerdict() {
      return observed ? 'exited' : 'live'
    },
    get exitStatus() {
      return observed
    },
    get lastCloseResult() {
      return closeResult
    },
    onExit: (listener) => (observed ? listener(observed) : void listeners.add(listener)),
    async close() {
      const isObserved = (): boolean => observed !== null
      const exited = isObserved() || (await proveExit(true).catch(() => false)) || isObserved()
      if (exited) {
        await folder.removeIfProvenExited(true)
      } else {
        releaseClaim()
        folder.holdUntilSwept(() => void acceptExit())
      }
      closeResult = exited ? { root: 'exited', tree: 'exited' } : { root: 'live', tree: null }
      return closeResult
    }
  }
}
