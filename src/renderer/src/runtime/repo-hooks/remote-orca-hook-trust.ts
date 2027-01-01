import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { UiMutateOrcaHookTrustParams } from '#shared/rpc-contract/client-ui/client-ui-hook-trust-params'
import { applyOrcaHookTrustMutation } from '#shared/workspace-setup/hooks/orca-hook-trust-entries'
export { applyOrcaHookTrustMutation } from '#shared/workspace-setup/hooks/orca-hook-trust-entries'
import { renameProjectGroupHookTrustHost } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import type { PersistedTrustedOrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import { sanitizeTrustedOrcaHooks } from '@/store/slices/ui/ui-slice-hydration-sanitizers'
import { runtimeEnvironmentPairingId } from '../hosts/teammate-views/teammate-view-environment'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import {
  onRuntimeEnvironmentRevisionsChanged,
  onRuntimeEnvironmentRevisionsPublished,
  onRuntimeEnvironmentsRetired
} from '../rpc/environment-revisions/runtime-environment-revision'
import {
  captureRuntimeTargetPairing,
  type RuntimeTargetPairing
} from '../rpc/environment-revisions/runtime-target-pairing'
import { ipcOrRuntimeTargetForHostId } from '../rpc/targets/runtime-client-target'

type PairedEnvironmentTarget = { kind: 'environment'; environmentId: string }
export type PairedHookTrustPairing = RuntimeTargetPairing<PairedEnvironmentTarget>

const MAX_READ_RETRIES_ON_CONCURRENT_WRITE = 4
const pairedTrustSyncChains = new Map<string, Promise<void>>()
const pairedTrustListeners = new Map<
  string,
  Set<(trust: PersistedTrustedOrcaHooks | null) => void>
>()
const pairedTrustAdmittedWriteSeqByEnv = new Map<string, number>()
const pairedTrustLatestByEnv = new Map<string, PersistedTrustedOrcaHooks>()
const invalidatedEnvsPendingPublish = new Set<string>()

function invalidatePairedTrustEnvironments(environmentIds: readonly string[]): void {
  const affected = new Set(environmentIds)
  for (const envId of [
    ...pairedTrustLatestByEnv.keys(),
    ...pairedTrustListeners.keys(),
    ...environmentIds
  ]) {
    const pairingId = runtimeEnvironmentPairingId(envId)
    if (affected.has(envId) || (pairingId !== null && affected.has(pairingId))) {
      pairedTrustLatestByEnv.delete(envId)
      pairedTrustAdmittedWriteSeqByEnv.set(
        envId,
        (pairedTrustAdmittedWriteSeqByEnv.get(envId) ?? 0) + 1
      )
      invalidatedEnvsPendingPublish.add(envId)
    }
  }
}

onRuntimeEnvironmentsRetired(invalidatePairedTrustEnvironments)
onRuntimeEnvironmentRevisionsChanged(invalidatePairedTrustEnvironments)
onRuntimeEnvironmentRevisionsPublished(() => {
  if (invalidatedEnvsPendingPublish.size === 0) {
    return
  }
  const envIds = [...invalidatedEnvsPendingPublish]
  invalidatedEnvsPendingPublish.clear()
  for (const envId of envIds) {
    // Notify only after replacement registrations are published so reloads capture the new pairing.
    notifyPairedTrustListeners(envId, null)
  }
})

export function isPairedRuntimeHostId(hostId: ExecutionHostId | null | undefined): boolean {
  return parseExecutionHostId(hostId)?.kind === 'runtime'
}

export function isPairedHookTrustPairing(value: unknown): value is PairedHookTrustPairing {
  return (
    typeof value === 'object' &&
    value !== null &&
    'target' in value &&
    'isCurrent' in value &&
    'assertCurrent' in value &&
    typeof value.isCurrent === 'function' &&
    typeof value.assertCurrent === 'function'
  )
}

export function capturePairedHookTrustPairing(
  hostId: ExecutionHostId | null | undefined
): PairedHookTrustPairing | null {
  const target = ipcOrRuntimeTargetForHostId(hostId)
  return target?.kind === 'environment' ? captureRuntimeTargetPairing(target) : null
}

/** Narrow desktop's multi-host repo list to the paired server's own repos, matching `runtime.listRepos()`. */
export function reposForPairedHookTrustHost(
  repos: readonly Repo[],
  hostId: ExecutionHostId | null | undefined
): readonly Repo[] {
  return isPairedRuntimeHostId(hostId)
    ? repos.filter((repo) => getRepoExecutionHostId(repo) === hostId)
    : repos
}

/** The host files its own groups under `local`; only this app calls them `runtime:<id>`. */
function readHostTrust(environmentId: string, value: unknown): PersistedTrustedOrcaHooks {
  const host = toRuntimeExecutionHostId(environmentId)
  return Object.fromEntries(
    Object.entries(sanitizeTrustedOrcaHooks(value)).flatMap(([key, entry]) => {
      const ours = renameProjectGroupHookTrustHost(key, LOCAL_EXECUTION_HOST_ID, host)
      return ours === null ? [] : [[ours, entry]]
    })
  )
}

function notifyPairedTrustListeners(
  environmentId: string,
  trust: PersistedTrustedOrcaHooks | null
): void {
  pairedTrustListeners.get(environmentId)?.forEach((listener) => listener(trust))
}

export function evictCachedPairedHostOrcaHookTrust(
  hostId: ExecutionHostId | null | undefined,
  repoId: string
): void {
  const target = ipcOrRuntimeTargetForHostId(hostId)
  if (!target || target.kind !== 'environment') {
    return
  }
  const envId = target.environmentId
  const cached = pairedTrustLatestByEnv.get(envId)
  if (!cached || !(repoId in cached)) {
    return
  }
  const next = { ...cached }
  delete next[repoId]
  pairedTrustLatestByEnv.set(envId, next)
  notifyPairedTrustListeners(envId, next)
}

function recordWrittenPairedTrust(
  environmentId: string,
  trust: PersistedTrustedOrcaHooks,
  pairing?: PairedHookTrustPairing
): PersistedTrustedOrcaHooks {
  if (pairing && !pairing.isCurrent()) {
    return trust
  }
  pairedTrustLatestByEnv.set(environmentId, trust)
  notifyPairedTrustListeners(environmentId, trust)
  return trust
}

export function subscribePairedHostOrcaHookTrust(
  hostId: ExecutionHostId | null | undefined,
  listener: (trust: PersistedTrustedOrcaHooks | null) => void
): () => void {
  const target = ipcOrRuntimeTargetForHostId(hostId)
  if (!target || target.kind !== 'environment') {
    return () => {}
  }
  const envId = target.environmentId
  const listeners = pairedTrustListeners.get(envId) ?? new Set()
  pairedTrustListeners.set(envId, listeners)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      pairedTrustListeners.delete(envId)
    }
  }
}

export async function readPairedHostOrcaHookTrust(
  hostId: ExecutionHostId | null | undefined,
  options: { signal?: AbortSignal; background?: boolean; pairing?: PairedHookTrustPairing } = {}
): Promise<PersistedTrustedOrcaHooks | null> {
  const pairing = options.pairing ?? capturePairedHookTrustPairing(hostId)
  if (!pairing) {
    return null
  }
  const envId = pairing.target.environmentId
  for (let attempt = 0; attempt <= MAX_READ_RETRIES_ON_CONCURRENT_WRITE; attempt += 1) {
    pairing.assertCurrent()
    while (pairedTrustSyncChains.has(envId)) {
      await waitForPromiseWithSignal(pairedTrustSyncChains.get(envId)!, options.signal)
      pairing.assertCurrent()
    }
    const startWriteSeq = pairedTrustAdmittedWriteSeqByEnv.get(envId) ?? 0
    const response = await callRuntimeRpc(pairing.target, 'ui.get', undefined, {
      timeoutMs: 15_000,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.background ? { background: true } : {})
    })
    pairing.assertCurrent()
    // Re-read after any write admitted while this read was in flight so revocations are never masked.
    if ((pairedTrustAdmittedWriteSeqByEnv.get(envId) ?? 0) !== startWriteSeq) {
      continue
    }
    const trust = readHostTrust(envId, response?.ui?.trustedOrcaHooks)
    pairedTrustLatestByEnv.set(envId, trust)
    notifyPairedTrustListeners(envId, trust)
    return trust
  }
  while (pairedTrustSyncChains.has(envId)) {
    await waitForPromiseWithSignal(pairedTrustSyncChains.get(envId)!, options.signal)
    pairing.assertCurrent()
  }
  return pairedTrustLatestByEnv.get(envId) ?? {}
}

/** Mutate `trustedOrcaHooks` atomically on a paired server, falling back to serialized `ui.get`/`ui.set` on older hosts. */
export function mutatePairedHostOrcaHookTrust(
  hostId: ExecutionHostId | null | undefined,
  requested: UiMutateOrcaHookTrustParams,
  options: { pairing?: PairedHookTrustPairing } = {}
): Promise<PersistedTrustedOrcaHooks | null> {
  const pairing = options.pairing ?? capturePairedHookTrustPairing(hostId)
  if (!pairing) {
    return Promise.resolve(null)
  }
  const envId = pairing.target.environmentId
  const repoId = renameProjectGroupHookTrustHost(
    requested.repoId,
    toRuntimeExecutionHostId(envId),
    LOCAL_EXECUTION_HOST_ID
  )
  if (repoId === null) {
    // Sent as is, this app's own `local` group would read as one of the host's.
    return Promise.reject(new Error('This folder group belongs to another host'))
  }
  const mutation = { ...requested, repoId }
  // Older versions of this app filed and still read a group under its own name: revoke that too.
  const mutations =
    requested.action === 'clear' && repoId !== requested.repoId ? [requested, mutation] : [mutation]
  // Bump synchronously so any concurrent ui.get already in flight discards its pre-write snapshot.
  pairedTrustAdmittedWriteSeqByEnv.set(
    envId,
    (pairedTrustAdmittedWriteSeqByEnv.get(envId) ?? 0) + 1
  )
  const prior = pairedTrustSyncChains.get(envId) ?? Promise.resolve()
  const next = prior.then(async () => {
    pairing.assertCurrent()
    try {
      let saved: { ui?: { trustedOrcaHooks?: unknown } } | undefined
      for (const each of mutations) {
        saved = await callRuntimeRpc(pairing.target, 'ui.mutateOrcaHookTrust', each, {
          timeoutMs: 15_000
        })
      }
      return recordWrittenPairedTrust(
        envId,
        readHostTrust(envId, saved?.ui?.trustedOrcaHooks),
        pairing
      )
    } catch (error) {
      if (!isMethodMissing(error, HOSTS_BEFORE.v1_4_313)) {
        throw error
      }
      // Older paired servers lack `ui.mutateOrcaHookTrust`; fall back to a serialized read-modify-write.
      const response = await callRuntimeRpc(pairing.target, 'ui.get', undefined, {
        timeoutMs: 15_000
      })
      pairing.assertCurrent()
      const current = sanitizeTrustedOrcaHooks(response?.ui?.trustedOrcaHooks)
      const updated = mutations.reduce(applyOrcaHookTrustMutation, current)
      if (updated === current) {
        return recordWrittenPairedTrust(envId, readHostTrust(envId, current), pairing)
      }
      const saved = await callRuntimeRpc(
        pairing.target,
        'ui.set',
        { trustedOrcaHooks: updated },
        { timeoutMs: 15_000 }
      )
      return recordWrittenPairedTrust(
        envId,
        readHostTrust(envId, saved?.ui?.trustedOrcaHooks ?? updated),
        pairing
      )
    }
  })
  const settled = next.then(
    () => undefined,
    () => undefined
  )
  pairedTrustSyncChains.set(envId, settled)
  void settled.finally(() => {
    if (pairedTrustSyncChains.get(envId) === settled) {
      pairedTrustSyncChains.delete(envId)
    }
  })
  return next
}

export function syncPairedHostOrcaHookTrustMutation(
  hostId: ExecutionHostId | null | undefined,
  mutation: UiMutateOrcaHookTrustParams,
  options: { silent?: boolean; pairing?: PairedHookTrustPairing } = {}
): Promise<PersistedTrustedOrcaHooks | null> {
  if (!isPairedRuntimeHostId(hostId)) {
    return Promise.resolve(null)
  }
  return mutatePairedHostOrcaHookTrust(hostId, mutation, { pairing: options.pairing }).catch(
    (error) => {
      console.error('[orca-hook-trust] failed to sync trust to paired host:', error)
      if (!options.silent) {
        toast.error(
          translate('worktree.archiveTrust.saveFailed', "Couldn't save orca.yaml approval."),
          {
            description: translate(
              'worktree.archiveTrust.saveFailedDescription',
              'Check that the repository host is reachable, then try again.'
            )
          }
        )
      }
      return null
    }
  )
}
