import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { PromiseSettlementWaiters } from '#shared/concurrency/promise-settlement-waiters'
import { AGENT_MODEL_CATALOG_PICKER_WAIT_MS } from './agent-model-catalog-listing-waiters'
import {
  PendingCatalogEnvironment,
  type AgentModelCatalogResolvedProbe
} from './agent-model-catalog-discovery'
import { isNativeLocalLocation } from '#shared/execution-host/execution-host'
import { canVerifyAccountDefault } from './agent-project-model-override'
import { onLiveAccount } from './agent-model-catalog-running-account'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentModelCatalogLiveListing } from './agent-model-catalog-store'
import type {
  AgentModelCatalogServiceDeps,
  AgentModelCatalogSource
} from './agent-model-catalog-service-contract'
import { agentModelCatalogFingerprintForRecord } from './agent-model-catalog-fingerprint'
import {
  catalogFolder,
  recordConfiguredDefault,
  sessionWorkspacePath
} from './agent-model-catalog-workspace'
import { independentAgentModelCatalog } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'

function learnsFromChat(agent: string): boolean {
  return agent !== 'dsh' && agent !== 'pi' && !independentAgentModelCatalog(agent)
}

function createLaunchReads() {
  type Read = (signal: AbortSignal) => Promise<AgentModelCatalogResolvedProbe>
  const slots = new PrioritySemaphore(2)
  const queued = new Map<string, Read>()
  return (key: string, signal: AbortSignal, read: Read) => {
    const join = queued.get(key)
    if (join) {
      return join(signal)
    }
    const owner = new AbortController()
    const run = async () => {
      const release = await slots.acquire(0, owner.signal)
      try {
        owner.signal.throwIfAborted()
        // A later launch may follow an edit. Share only until we start reading.
        queued.delete(key)
        return await read(owner.signal)
      } finally {
        release()
      }
    }
    const waiters = new PromiseSettlementWaiters(run())
    const wait = (reader: AbortSignal) =>
      waiters.wait({
        signal: reader,
        onAbandon: () => {
          if (!waiters.waiterCount) {
            if (queued.get(key) === wait) {
              queued.delete(key)
            }
            owner.abort()
          }
        }
      })
    queued.set(key, wait)
    return wait(signal)
  }
}

/** Resolve saved inputs alongside the launch without running discovery or waiting on a provider. */
function captureLaunchInputs(
  deps: AgentModelCatalogServiceDeps,
  record: AgentSessionRecord,
  source: AgentModelCatalogSource,
  lifetime: AbortSignal,
  readInputs: ReturnType<typeof createLaunchReads>
) {
  const resolve = deps.probes?.[record.provider]?.resolve
  if (
    !resolve ||
    record.provider === 'zcode' || // Its lazy listing has no input resolver.
    !isNativeLocalLocation(record.location) ||
    !learnsFromChat(record.provider) ||
    !canVerifyAccountDefault(record.provider) ||
    !source()
  ) {
    return
  }
  const inputs = deps.store.captureCatalogInputs()
  const started = Promise.withResolvers<void>()
  let spawned = false
  source.startupSpawned = () => {
    spawned = true
    started.resolve()
  }
  const ended = new AbortController()
  const retired = deps.store.retirements.signal(record.provider)
  const signal = AbortSignal.any([lifetime, ended.signal, retired])
  const current = () => !signal.aborted && source()
  const release = () => {
    ended.abort()
    started.resolve()
    inputs.release()
  }
  let permitOnTimeout: DefaultCheck | undefined
  const check = async () => {
    const workspace = await sessionWorkspacePath(deps, record)
    if (!workspace || !current()) {
      return
    }
    const folder = deps.listsInChatFolder?.has(record.provider) ? workspace : undefined
    const key = agentModelCatalogFingerprintForRecord(record, folder)
    inputs.pin(key)
    const read = () =>
      readInputs(JSON.stringify([key, workspace]), signal, (shared) =>
        resolve(record.accountHome, workspace, 'saved', { signal: shared })
      )
    const allowed = (target: string) => target === key && inputs.currentDefault(key)
    permitOnTimeout = allowed
    const resolved = await read().catch(async (error: unknown) => {
      if (!(error instanceof PendingCatalogEnvironment)) {
        return null
      }
      // A cold host may only start capturing the profile as the adapter acquires.
      await (error.firstRun ?? started.promise)
      return current() ? read().catch(() => null) : null
    })
    permitOnTimeout = undefined
    if (!current()) {
      return
    }
    // A newer miss still wins the lookup, but a matching last known stamp can confirm the chat.
    if (
      resolved?.inputStamp &&
      !inputs.observe(key, resolved.inputStamp, resolved.alternateInputStamp, spawned) &&
      !inputs.currentDefault(key, resolved.inputStamp)
    ) {
      return
    }
    return allowed
  }
  const unconfirmed = () => {
    if (permitOnTimeout && current()) {
      // A timed-out lookup, like a miss, cannot disprove this launch. Ignore its late answer.
      ended.abort()
      return permitOnTimeout
    }
    release()
    return () => false
  }
  source.startupDefault = new PromiseSettlementWaiters(check())
    .wait({ signal, timeoutMs: AGENT_MODEL_CATALOG_PICKER_WAIT_MS })
    .then((allowed) => allowed ?? unconfirmed(), unconfirmed)
  return release
}

type DefaultCheck = (key: string) => boolean

// Serialize workspace checks only after launch resolution. A late result cannot undo a newer save.
function createDefaultRecorder() {
  type Reports = { pending: number; saved: number; tail: Promise<void> }
  const queues = new Map<string, Reports>()
  let reported = 0
  return async (
    key: string,
    check: DefaultCheck | Promise<DefaultCheck> | undefined,
    current: () => boolean,
    write: (valid: () => boolean) => Promise<boolean>
  ) => {
    const sequence = ++reported
    const queue = queues.get(key) ?? { pending: 0, saved: 0, tail: Promise.resolve() }
    queues.set(key, queue)
    queue.pending++
    try {
      const allowed = await check
      const valid = () => sequence > queue.saved && current() && allowed?.(key) !== false
      const apply = async () => {
        if (valid() && (await write(valid))) {
          queue.saved = sequence
        }
      }
      queue.tail = queue.tail.then(apply).catch(() => {})
      await queue.tail
    } finally {
      if (--queue.pending === 0) {
        queues.delete(key)
      }
    }
  }
}

function createWorkspaceLeases(signal: AbortSignal) {
  const workspaces = new Map<string, { holders: number }>()
  const retireContext = (workspaceId?: string): void => {
    if (workspaceId === undefined) {
      workspaces.clear()
    } else {
      workspaces.delete(workspaceId)
    }
  }
  const leaseWorkspace = (id?: string) => {
    const epoch = id === undefined ? undefined : (workspaces.get(id) ?? { holders: 0 })
    if (epoch && id !== undefined) {
      epoch.holders += 1
      workspaces.set(id, epoch)
    }
    let released = false
    return {
      current: () =>
        !released && !signal.aborted && (id === undefined || workspaces.get(id) === epoch),
      release: () => {
        if (released) {
          return
        }
        released = true
        if (epoch && id !== undefined && --epoch.holders === 0 && workspaces.get(id) === epoch) {
          workspaces.delete(id)
        }
      }
    }
  }
  return { leaseWorkspace, retireContext }
}

export function createAgentModelCatalogLiveListings(
  deps: AgentModelCatalogServiceDeps,
  signal: AbortSignal
) {
  const { leaseWorkspace, retireContext } = createWorkspaceLeases(signal)
  const readInputs = createLaunchReads()
  const recordIdentity = (record: AgentSessionRecord): string =>
    JSON.stringify([
      record.provider,
      record.accountHome,
      record.location,
      record.launchDirectory,
      deps.drivesRecord(record)
    ])
  const captureSource = (
    origin: Pick<AgentSessionRecord, 'provider' | 'location'>
  ): AgentModelCatalogSource => {
    const lease = leaseWorkspace(
      deps.listsInChatFolder?.has(origin.provider) ? origin.location.workspaceId : undefined
    )
    const revision = deps.store.retirementRevision(origin.provider)
    let bound: AgentSessionRecord | undefined =
      'sessionId' in origin ? deps.getRecord(String(origin.sessionId)) : undefined
    let identity = bound && recordIdentity(bound)
    let releaseInputs: (() => void) | undefined
    const source: AgentModelCatalogSource = Object.assign(
      () =>
        lease.current() &&
        deps.store.retirementRevision(origin.provider) === revision &&
        (!bound || recordIdentity(deps.getRecord(bound.sessionId) ?? bound) === identity),
      {
        release: () => {
          releaseInputs?.()
          lease.release()
        },
        bind: (record: AgentSessionRecord, passiveRelayRebind = false) => {
          if (!bound) {
            bound = record
            identity = recordIdentity(record)
            if (!passiveRelayRebind) {
              releaseInputs = captureLaunchInputs(deps, record, source, signal, readInputs)
            }
          }
        }
      }
    )
    if (bound) {
      releaseInputs = captureLaunchInputs(deps, bound, source, signal, readInputs)
    }
    return source
  }
  const recordDefault = createDefaultRecorder()
  // A running chat's saves for agents kept per folder, which wait on a folder lookup.
  const liveWrites = new Map<string, Promise<void>>()
  /** The catalog a session's own listings belong to: its pinned account and host, and its folder
   *  for an agent kept per folder. */
  const sessionCatalogKey = async (record: AgentSessionRecord): Promise<string> =>
    agentModelCatalogFingerprintForRecord(
      record,
      await catalogFolder(deps, record.provider, undefined, record)
    )
  const saveLiveListing = (
    record: AgentSessionRecord,
    listing: AgentModelCatalogLiveListing,
    fingerprint: string,
    current: () => boolean,
    defaultCurrent?: DefaultCheck | Promise<DefaultCheck>
  ): Promise<void> => {
    if (!current()) {
      return Promise.resolve()
    }
    const { configuredDefault, ...listed } = listing
    const saved = deps.store.recordSuccess(
      fingerprint,
      record.provider,
      { ...listed, origin: 'live-session' },
      'live'
    )
    if (saved && configuredDefault !== undefined) {
      return recordDefault(fingerprint, defaultCurrent, current, (valid) =>
        recordConfiguredDefault(deps, record, fingerprint, configuredDefault, valid, saved.live)
      )
    }
    return Promise.resolve()
  }
  return {
    captureSource,
    retireContext,
    providerStarted(record: AgentSessionRecord, source?: () => boolean) {
      const liveRecord = onLiveAccount(deps, record)
      const receipt = leaseWorkspace(record.location.workspaceId)
      const current = () =>
        receipt.current() &&
        source?.() !== false &&
        deps.getRecord(record.sessionId)?.lease.runtimeFence === record.lease.runtimeFence
      void sessionCatalogKey(liveRecord)
        .then((fingerprint) => {
          if (current()) {
            deps.store.expireFailure(fingerprint)
          }
        })
        .catch(() => {})
        .finally(receipt.release)
    },
    recordLiveListing(
      sessionId: string,
      listing: AgentModelCatalogLiveListing,
      source?: () => boolean,
      launch?: AgentModelCatalogSource
    ) {
      launch?.startupSpawned?.()
      const record = deps.getRecord(sessionId)
      if (
        !record ||
        !deps.drivesRecord(record) ||
        // DSH can retain a workspace's earlier .env. Only discovery can populate its shared list.
        !learnsFromChat(record.provider)
      ) {
        return
      }
      const liveRecord = onLiveAccount(deps, record)
      const receipt = leaseWorkspace(record.location.workspaceId)
      const current = () =>
        receipt.current() &&
        source?.() !== false &&
        deps.getRecord(record.sessionId)?.lease.runtimeFence === record.lease.runtimeFence
      if (!current()) {
        receipt.release()
        return
      }
      // Capture before either the per-session queue or the folder lookup can yield.
      const defaults =
        listing.configuredDefault === undefined || launch?.startupDefault
          ? null
          : deps.store.captureCatalogInputs()
      const release = () => {
        defaults?.release()
        receipt.release()
      }
      const save = (fingerprint: string): void => {
        defaults?.pin(fingerprint)
        // Only the folder lookup and inventory write serialize here. Defaults have their own queue.
        void saveLiveListing(
          liveRecord,
          listing,
          fingerprint,
          current,
          launch?.startupDefault ?? defaults?.currentDefault
        ).finally(release)
      }
      if (!deps.listsInChatFolder?.has(record.provider)) {
        try {
          save(agentModelCatalogFingerprintForRecord(liveRecord))
        } catch (error) {
          release()
          throw error
        }
        return
      }
      // In report order: a folder lookup that resolves late must not let an older listing land last.
      const writing = (liveWrites.get(sessionId) ?? Promise.resolve())
        .then(async () => save(await sessionCatalogKey(liveRecord)))
        .catch((error: unknown) => {
          release()
          console.warn('[agent-model-catalog] could not save a chat model list:', error)
        })
        .finally(() => {
          if (liveWrites.get(sessionId) === writing) {
            liveWrites.delete(sessionId)
          }
        })
      liveWrites.set(sessionId, writing)
    }
  }
}
