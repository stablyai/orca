import { createHash } from 'node:crypto'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type {
  ManagedProviderProcess,
  ProviderProcessExit
} from '../../provider-process/managed-provider-process'
import type { ProviderProcessCloseResult } from '../../provider-process/provider-process-close'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import {
  launchRelayedProviderProcess,
  takeProviderRelayRunPlacement,
  type KeptProviderRelay
} from '../../provider-relay/app-provider-relays'
import { KeptProviderRelayUnreachableError } from '../../provider-relay/provider-relay-kept-rebind'
import { RELAYED_CHILD_HANDED_OFF } from '../../provider-relay/relayed-provider-child'
import { claimProviderRelayLaunch } from '../../provider-relay/provider-relay-shared-agents'
import { readProcessStartTimeMs } from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type { AcpLaunchGate } from '../launch/acp-launch-gate'
import {
  acpKeptTempRoot,
  acpKeptTempRootHasHeld,
  reserveAcpKeptTempFolder,
  type AcpKeptTempFolder
} from '../launch/acp-kept-temp-folders'
import { proveKeptAcpAttemptExited } from '../launch/acp-kept-temp-sweep'
import { acpRelayFloorsBySession } from '../process/acp-relay-turns'
import { acpCredentialStoreKey } from './acp-shared-server-key'
import * as relayKeep from './acp-shared-server-relay-keep'
import { createSharedServerIsolatedCwd } from './acp-shared-server-temp'
import type * as serverTypes from './acp-shared-server-types'

export const { acpSharedRelayAgent } = relayKeep

type AcpSharedServerRelayedLaunchResult =
  | { kind: 'fallback' }
  | { kind: 'canceled' }
  | serverTypes.AcpSharedServerRelayedLaunch

class PreSpawnAbortError extends Error {
  constructor(readonly refused: boolean) {
    super(refused ? 'refused' : 'canceled')
  }
}

export async function launchRelayedSharedServerProcess(input: {
  launch: ProviderProcessLaunch
  dataDirectory: string
  agent: string
  accountKey?: string
  serverKey?: string
  credentialStoreKey?: string
  dialect?: AcpLaunchSpec['dialect']
  launchNote?: string
  attach?: KeptProviderRelay
  placement?: serverTypes.AcpSharedServerRelayPlacement
  launchGate?: AcpLaunchGate
  logger?: StructuredAgentSessionLogger
  isolatedCwd?: boolean
  isCanceled: () => boolean
  onUnproven?: (owner: serverTypes.AcpUnprovenRelayOwner) => void
}): Promise<AcpSharedServerRelayedLaunchResult> {
  const poolKey = createHash('sha256')
    .update(acpCredentialStoreKey(input.launch, input.credentialStoreKey))
    .digest('hex')
  const root = await acpKeptTempRoot(input.dataDirectory, input.agent, poolKey)
  const { attach } = input
  const prepared = await relayKeep.prepareSharedRelayTempFolder({ ...input, poolKey, root })
  const { attemptId, chatKey } = prepared
  let { folder } = prepared
  const launchFinished = Promise.withResolvers<void>()
  const ownerListeners = new Set<() => void>()
  let [ownerSettled, pendingCanceled] = [false, false]
  let adoptedManaged: serverTypes.AcpSharedServerProcess | null = null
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
  const pendingOwner: serverTypes.AcpUnprovenRelayOwner = {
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
    await (attach ? folder?.removeIfProvenExited(false) : folder?.removeUnused())
    settleOwner()
    launchFinished.resolve()
  }
  let floor = Number.POSITIVE_INFINITY
  let durableFn: (force: boolean) => Promise<boolean> = async () => true
  const floors = acpRelayFloorsBySession(Boolean(input.dialect?.childSessionStop))
  let relayed
  try {
    const relayOpts = relayKeep.buildSharedRelayProcessOptions({
      ...input,
      chatKey,
      floors,
      getFloor: () => floor,
      durable: (f) => durableFn(f)
    })
    relayed = await launchRelayedProviderProcess(input.launch, {
      ...relayOpts,
      beforeSpawn: async (spec, _daemon, client) => {
        assertBeforeSpawn()
        const reserved = await reserveAcpKeptTempFolder(client, { ...input, poolKey, attemptId })
        if (!reserved) {
          return null
        }
        const { path } = reserved.folder
        const cwd = input.isolatedCwd
          ? await createSharedServerIsolatedCwd(path, () => reserved.folder.removeUnused())
          : spec.cwd
        folder = reserved.folder
        input.launchGate?.retain(pendingOwner)
        return {
          ...spec,
          ...(cwd === undefined ? {} : { cwd }),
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
    await (attach ? finishUnused() : Promise.resolve(finishUnanswered()))
    throw error
  }
  if (!relayed) {
    await finishUnused()
    return { kind: 'fallback' }
  }
  floor = relayed.child.attachResult?.maxClientRequestId ?? 0
  const taken = takeProviderRelayRunPlacement(chatKey)
  const placement = taken.kind === 'relayed' ? taken : attach ? input.placement : undefined
  if ((!folder && !attach) || !placement || placement.kind !== 'relayed') {
    const fail = relayKeep.failRelayedPlacement
    return fail(relayed, finishUnused, releaseClaim, finishUnanswered, chatKey)
  }
  const wrap = relayKeep.wrapRelayedManagedProcess
  const managed = wrap(relayed, folder, releaseClaim, withRelayExitProof)
  adoptedManaged = managed
  if (pendingCanceled || input.isCanceled()) {
    const cancel = relayKeep.cancelRelayedLaunch
    const onUnproven = () => input.onUnproven?.(pendingOwner)
    await cancel(relayed, managed, chatKey, finishUnused, settleOwner, launchFinished, onUnproven)
    return { kind: 'canceled' }
  }
  launchFinished.resolve()
  const setDurable = (fn: (force: boolean) => Promise<boolean>) => void (durableFn = fn)
  return relayKeep.buildRelayedLaunchResult(
    relayed,
    managed,
    chatKey,
    floors,
    setDurable,
    placement,
    serverStartTimeMs,
    settleOwner,
    folder?.currentOwner().serverKey
  )
}

function withRelayExitProof(
  managed: ManagedProviderProcess,
  folder: AcpKeptTempFolder,
  noteOwnerExited: () => void,
  releaseClaim: () => void
): serverTypes.AcpSharedServerProcess {
  let observed: ProviderProcessExit | null = null
  let handedOff = false
  let closeResult: ProviderProcessCloseResult | null = null
  const listeners = new Set<(exit: ProviderProcessExit) => void>()
  managed.child.once(RELAYED_CHILD_HANDED_OFF, () => {
    handedOff = true
    releaseClaim()
    void folder.removeIfProvenExited(false)
  })
  const acceptExit = (): true => {
    if (!observed) {
      observed = managed.exitStatus ?? relayKeep.RELAY_FALLBACK_EXIT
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
    if (observed || handedOff) {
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
      return observed || handedOff ? 'exited' : 'live'
    },
    get exitStatus() {
      return observed
    },
    get lastCloseResult() {
      return closeResult
    },
    onExit: (listener) => (observed ? listener(observed) : void listeners.add(listener)),
    async close() {
      if (handedOff) {
        return (closeResult = { root: 'exited', tree: 'exited' })
      }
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
