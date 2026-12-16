import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { probeAntigravityUsageVault } from '../../../antigravity/native-account-vault-probe'
import { credentialFileExists } from '../../../credentials/credential-file-io'
import {
  getAntigravityAccountService,
  getAntigravityAccountVaultPath
} from '../../../antigravity/native-account-host'
import {
  readAntigravityUsageSnapshot,
  recordAntigravityUsageReading,
  seedAntigravityCachedUsage,
  type AntigravityUsageLoginToken,
  type AntigravityUsageRecordResult,
  type AntigravityUsageSnapshot
} from '../../../antigravity/native-account-usage-reading'
import {
  readInactiveAntigravityAccounts,
  recordInactiveAntigravityUsageReadings,
  type InactiveAntigravityCandidatesSnapshot,
  type InactiveAntigravityUsageRecordInput
} from '../../../antigravity/native-account-inactive-usage'
import { sweepStaleInactiveAntigravityHomes } from './antigravity-inactive-account-usage'
import type { AntigravityAccountService } from '../../../antigravity/native-account-service'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../../wsl/discovery/wsl-default-distro'

export type AntigravityRecorderSnapshot = AntigravityUsageSnapshot & {
  readDirect?: () => Promise<{
    login: AntigravityUsageLoginToken | null
    recorder: AntigravityAccountUsageRecorder
  } | null>
}

export type AntigravityAccountUsageRecorder = {
  readSnapshot(
    target: RateLimitRuntimeTarget,
    signal?: AbortSignal
  ): Promise<AntigravityRecorderSnapshot>
  finish(
    target: RateLimitRuntimeTarget,
    before: AntigravityUsageLoginToken,
    limits: ProviderRateLimits,
    signal?: AbortSignal
  ): Promise<AntigravityUsageRecordResult | null>
  seedCachedUsage(
    target: RateLimitRuntimeTarget,
    accountId: string,
    limits: ProviderRateLimits
  ): Promise<AntigravityAccountUsage[]>
  readInactiveCandidates?(
    target: RateLimitRuntimeTarget,
    signal?: AbortSignal
  ): Promise<InactiveAntigravityCandidatesSnapshot>
  recordInactiveReadings?(
    target: RateLimitRuntimeTarget,
    inputs: readonly InactiveAntigravityUsageRecordInput[]
  ): Promise<AntigravityAccountUsage[] | null>
}

async function resolveVaultTarget(
  target: RateLimitRuntimeTarget
): Promise<{ serviceTarget: RateLimitRuntimeTarget; vaultPath: string } | null> {
  if (target.runtime === 'wsl') {
    if (process.platform !== 'win32') {
      return null
    }
    let distro = target.wslDistro?.trim() || null
    if (!distro) {
      const resolved = await resolveWslDefaultDistro()
      distro = resolved === UNRESOLVED_WSL_DEFAULT ? null : resolved
    }
    if (!distro) {
      return null
    }
    return {
      serviceTarget: { runtime: 'wsl', wslDistro: distro },
      vaultPath: getAntigravityAccountVaultPath(distro)
    }
  }
  return {
    serviceTarget: { runtime: 'host', wslDistro: null },
    vaultPath: getAntigravityAccountVaultPath()
  }
}

/** Prompt-free recorder backed by one AntigravityAccountService instance. */
export function createAntigravityAccountUsageRecorderForService(
  service: AntigravityAccountService
): AntigravityAccountUsageRecorder {
  return {
    readSnapshot: async (target, signal) =>
      (await service.runPromptFreeUsageOp(
        (deps, persistVerified) =>
          readAntigravityUsageSnapshot(deps, target, persistVerified, signal),
        'parallel',
        signal
      )) ?? { accounts: [], login: null },
    finish: async (target, before, limits, signal) =>
      // Never block usage completion behind an unanswered Keychain prompt; null preserves existing accounts.
      (await service.runPromptFreeUsageOp(
        (deps) => recordAntigravityUsageReading(deps, target, before, limits, signal),
        'skip',
        signal
      )) ?? null,
    seedCachedUsage: async (target, accountId, limits) =>
      (await service.runPromptFreeUsageOp(
        (deps) => seedAntigravityCachedUsage(deps, target, accountId, limits),
        'skip'
      )) ?? [],
    readInactiveCandidates: async (target, signal) =>
      (await service.runPromptFreeUsageOp(
        (deps) => readInactiveAntigravityAccounts(deps, target, signal),
        'parallel',
        signal
      )) ?? { activeAccountId: null, selectedAccountId: null, hasActiveLogin: false, accounts: [] },
    recordInactiveReadings: async (target, inputs) =>
      (await service.runPromptFreeUsageOp(
        (deps) => recordInactiveAntigravityUsageReadings(deps, target, inputs),
        'skip'
      )) ?? null
  }
}

/** Prompt-free recorder for the target’s native login and saved accounts. */
export function createAntigravityAccountUsageRecorder(): AntigravityAccountUsageRecorder {
  if (process.platform !== 'win32') {
    void sweepStaleInactiveAntigravityHomes().catch(() => {})
  }
  return {
    async readSnapshot(target, signal) {
      if (signal?.aborted) {
        return { accounts: [], login: null }
      }
      const resolved = await resolveVaultTarget(target)
      if (signal?.aborted || !resolved) {
        return { accounts: [], login: null }
      }
      const vault = await probeAntigravityUsageVault(resolved.vaultPath)
      if (signal?.aborted) {
        return { accounts: [], login: null }
      }
      if (vault.status === 'error') {
        throw vault.error
      }
      const { serviceTarget } = resolved
      // Without saved accounts, a direct login is read only once usage has found agy on the host.
      const deferred: AntigravityRecorderSnapshot =
        serviceTarget.runtime === 'wsl'
          ? { accounts: [], login: null }
          : {
              accounts: [],
              login: null,
              async readDirect() {
                if (signal?.aborted) {
                  return null
                }
                const service = await getAntigravityAccountService(serviceTarget)
                if (signal?.aborted) {
                  return null
                }
                const recorder = createAntigravityAccountUsageRecorderForService(service)
                const { login } = await recorder.readSnapshot(serviceTarget, signal)
                return signal?.aborted ? null : { login, recorder }
              }
            }
      if (vault.status === 'missing') {
        return deferred
      }
      const service = await getAntigravityAccountService(serviceTarget)
      if (signal?.aborted) {
        return { accounts: [], login: null }
      }
      const saved = await service.runPromptFreeUsageOp(
        (deps, persistVerified) =>
          readAntigravityUsageSnapshot(deps, serviceTarget, persistVerified, signal, true),
        'parallel',
        signal
      )
      return saved === null ? deferred : (saved ?? { accounts: [], login: null })
    },
    async finish(target, before, limits, signal) {
      if (signal?.aborted) {
        return null
      }
      const resolved = await resolveVaultTarget(target)
      if (signal?.aborted || !resolved) {
        return null
      }
      const vault = await probeAntigravityUsageVault(resolved.vaultPath)
      if (signal?.aborted) {
        return null
      }
      // An unreadable vault reads as empty and would clear the saved selection, so fail closed:
      // keep a quota-free reading such as a sign-in hold, and drop quota without touching accounts.
      if (vault.status === 'error') {
        return limits.status === 'ok' ? { switched: true, account: null, accounts: null } : null
      }
      // The login came from saved accounts, so compare it even if the vault went away.
      const service = await getAntigravityAccountService(resolved.serviceTarget)
      if (signal?.aborted) {
        return null
      }
      return createAntigravityAccountUsageRecorderForService(service).finish(
        resolved.serviceTarget,
        before,
        limits,
        signal
      )
    },
    async seedCachedUsage(target, accountId, limits) {
      const resolved = await resolveVaultTarget(target)
      if (!resolved || !(await credentialFileExists(resolved.vaultPath))) {
        return []
      }
      const service = await getAntigravityAccountService(resolved.serviceTarget)
      return createAntigravityAccountUsageRecorderForService(service).seedCachedUsage(
        resolved.serviceTarget,
        accountId,
        limits
      )
    },
    async readInactiveCandidates(target, signal) {
      const empty: InactiveAntigravityCandidatesSnapshot = {
        activeAccountId: null,
        selectedAccountId: null,
        hasActiveLogin: false,
        accounts: []
      }
      if (signal?.aborted) {
        return empty
      }
      const resolved = await resolveVaultTarget(target)
      if (signal?.aborted || !resolved || !(await credentialFileExists(resolved.vaultPath))) {
        return empty
      }
      const service = await getAntigravityAccountService(resolved.serviceTarget)
      return createAntigravityAccountUsageRecorderForService(service).readInactiveCandidates!(
        resolved.serviceTarget,
        signal
      )
    },
    async recordInactiveReadings(target, inputs) {
      const resolved = await resolveVaultTarget(target)
      if (!resolved || !(await credentialFileExists(resolved.vaultPath))) {
        return null
      }
      const service = await getAntigravityAccountService(resolved.serviceTarget)
      return createAntigravityAccountUsageRecorderForService(service).recordInactiveReadings!(
        resolved.serviceTarget,
        inputs
      )
    }
  }
}
