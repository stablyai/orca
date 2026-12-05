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
  providerRelayRouteInstalled,
  takeProviderRelayRunPlacement
} from '../../provider-relay/app-provider-relays'
import { KeptProviderRelayUnreachableError } from '../../provider-relay/provider-relay-kept-rebind'
import { claimProviderRelayLaunch } from '../../provider-relay/provider-relay-shared-agents'
import {
  RELAYED_CHILD_HANDED_OFF,
  type RelayedProviderChild
} from '../../provider-relay/relayed-provider-child'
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
import { createSharedRelayLaunchKeep } from './acp-shared-server-kept-state'
import { acpCredentialStoreKey } from './acp-shared-server-key'
import type { AcpSharedServerProcess, AcpSharedServerRelayBinding, AcpUnprovenRelayOwner } from './acp-shared-server-types'

type AcpSharedServerRelayPlacement = Extract<AgentSessionRunPlacementLaunch, { kind: 'relayed' }>
type AcpSharedServerRelayedLaunchResult =
  | { kind: 'fallback' }
  | { kind: 'canceled' }
  | {
      kind: 'relayed'
      managed: AcpSharedServerProcess
      placement: AcpSharedServerRelayPlacement
      relay: AcpSharedServerRelayBinding
      adoptOwner: () => void
    }

class PreSpawnAbortError extends Error {
  constructor(readonly refused: boolean) {
    super(refused ? 'refused' : 'canceled')
  }
}

const FALLBACK_EXIT: ProviderProcessExit = {
  code: null,
  signal: null,
  processless: false,
  outcomeLost: true
}

export const acpSharedRelayAgent = (agent: string): string => `acp-shared:${agent}`

export async function launchRelayedSharedServerProcess(input: {
  launch: ProviderProcessLaunch
  specKey: string
  dataDirectory: string
  agent: string
  accountKey?: string
  credentialStoreKey?: string
  launchGate?: AcpLaunchGate
  logger?: StructuredAgentSessionLogger
  isCanceled: () => boolean
  onUnproven?: (owner: AcpUnprovenRelayOwner) => void
}): Promise<AcpSharedServerRelayedLaunchResult> {
  if (!providerRelayRouteInstalled()) {
    return { kind: 'fallback' }
  }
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
  const isOwnerSettled = (): boolean => ownerSettled
  const settleOwner = (): void => {
    if (!ownerSettled) {
      ownerSettled = true
      ownerListeners.forEach((listener) => listener())
      ownerListeners.clear()
    }
  }
  const recordOwnerProcess = async (relayId: string, pid: number): Promise<number | null> => {
    const startedAtMs = await readProcessStartTimeMs(pid).catch(() => null)
    const meta = { scope: 'acp-kept-temp', path: folder?.path }
    await folder
      ?.updateOwner({
        relayId,
        observedAtMs: performance.timeOrigin + performance.now(),
        agentProcess: { pid, startedAtMs }
      })
      .catch((error: unknown) =>
        input.logger?.warn('ACP kept temp owner update failed after spawn', { ...meta, error })
      )
    return startedAtMs
  }
  const pendingOwner: AcpUnprovenRelayOwner = {
    onExit: (listener) => (ownerSettled ? listener() : void ownerListeners.add(listener)),
    close: async () => {
      pendingCanceled = true
      await launchFinished.promise
      if (isOwnerSettled()) {
        return true
      }
      if (adoptedManaged) {
        return (await adoptedManaged.close().catch(() => null))?.root === 'exited'
      }
      if (!folder) {
        return (settleOwner(), true)
      }
      const proven = await proveKeptAcpAttemptExited(folder.currentOwner(), {
        requestClose: true,
        onDiscovered: async (relayId, pid) => void (await recordOwnerProcess(relayId, pid))
      }).catch(() => false)
      if (!proven) {
        return isOwnerSettled()
      }
      await folder.removeIfProvenExited(true)
      return (settleOwner(), true)
    }
  }

  let serverStartTimeMs: number | null = null
  const releaseClaim = claimProviderRelayLaunch(chatKey)
  const assertBeforeSpawn = (): void => {
    if (input.isCanceled() || pendingCanceled) {
      throw new PreSpawnAbortError(false)
    }
    if (acpKeptTempRootHasHeld(root)) {
      throw new PreSpawnAbortError(true)
    }
  }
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
  const keep = createSharedRelayLaunchKeep(input.agent, input.specKey)
  let relayed
  try {
    relayed = await launchRelayedProviderProcess(input.launch, {
      chatKey,
      markers: keep.markers,
      keep: keep.keep,
      only: 'spawn',
      servesManyFolders: true,
      durable: keep.durable,
      beforeSpawn: async (spec, _daemon, client) => {
        assertBeforeSpawn()
        const reserved = await reserveAcpKeptTempFolder(client, { ...input, poolKey, attemptId })
        if (!reserved) {
          return null
        }
        folder = reserved.folder
        input.launchGate?.retain(pendingOwner)
        const { path } = reserved.folder
        return {
          ...spec,
          spawnFence: reserved.spawnFence,
          env: { ...spec.env, TMPDIR: path, TEMP: path, TMP: path }
        }
      },
      assertBeforeSpawn,
      recordSpawn: async (relayId, pid) => {
        serverStartTimeMs = await recordOwnerProcess(relayId, pid)
      }
    })
  } catch (error) {
    if (error instanceof PreSpawnAbortError) {
      await finishUnused()
      if (error.refused) {
        throw new KeptProviderRelayUnreachableError(chatKey)
      }
      return { kind: 'canceled' }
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
    relayed.child,
    folder,
    relayed.child.noteOwnerExited,
    releaseClaim
  )
  adoptedManaged = managed
  if (pendingCanceled || input.isCanceled()) {
    const result = await managed.close().catch(() => null)
    if (result?.root === 'exited' || managed.rootVerdict === 'exited') {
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
  const agentStartTimeMs = serverStartTimeMs !== null ? { agentStartTimeMs: serverStartTimeMs } : {}
  return {
    kind: 'relayed',
    managed,
    placement: { ...placement, ...agentStartTimeMs },
    relay: keep.bind(chatKey, placement.relayId, relayed.child, false),
    adoptOwner: settleOwner
  }
}

export function withRelayExitProof(
  managed: ManagedProviderProcess,
  child: RelayedProviderChild,
  folder: AcpKeptTempFolder,
  noteOwnerExited: () => void,
  releaseClaim: () => void
): AcpSharedServerProcess {
  let observed: ProviderProcessExit | null = null
  let closeResult: ProviderProcessCloseResult | null = null
  const listeners = new Set<(exit: ProviderProcessExit) => void>()
  child.once(RELAYED_CHILD_HANDED_OFF, () => (releaseClaim(), void folder.removeIfProvenExited(false)))
  const acceptExit = (): true => {
    if (!observed && !child.handedOff) {
      observed = managed.exitStatus ?? FALLBACK_EXIT
      releaseClaim()
      noteOwnerExited()
      void folder.removeIfProvenExited(true)
      listeners.forEach((listener) => listener(observed!))
      listeners.clear()
    }
    return true
  }
  const proveExit = (requestClose: boolean) =>
    child.handedOff
      ? Promise.resolve(true)
      : proveKeptAcpAttemptExited(folder.currentOwner(), {
          requestClose,
          ...(requestClose ? { closeWaitMs: 15_000 } : {}),
          shouldAbort: () => child.handedOff
        }).then((proven) => (child.handedOff ? true : proven ? acceptExit() : false))
  managed.onExit(() => {
    if (observed || child.handedOff) {
      return
    }
    releaseClaim()
    void proveExit(false)
      .catch(() => false)
      .then((proven) => !proven && !observed && !child.handedOff && folder.holdUntilSwept(() => void acceptExit()))
  })
  return {
    ...managed,
    get rootVerdict() {
      return observed || child.handedOff ? 'exited' : 'live'
    },
    get exitStatus() {
      return observed
    },
    get lastCloseResult() {
      return closeResult
    },
    onExit: (listener) => (observed ? listener(observed) : void listeners.add(listener)),
    async close() {
      const isObserved = (): boolean => observed !== null || child.handedOff
      const exited = isObserved() || (await proveExit(true).catch(() => false)) || isObserved()
      if (exited && !child.handedOff) {
        await folder.removeIfProvenExited(true)
      } else if (!exited) {
        releaseClaim()
        folder.holdUntilSwept(() => void acceptExit())
      }
      closeResult = exited ? { root: 'exited', tree: 'exited' } : { root: 'live', tree: null }
      return closeResult
    }
  }
}
