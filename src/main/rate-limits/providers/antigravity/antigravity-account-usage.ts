import { localAccountRuntimeTargetKey } from '../../../../shared/agent-accounts/local-account-runtime'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { probeAntigravityUsageVault } from '../../../antigravity/accounts/native-account-vault-probe'
import { credentialFileExists } from '../../../credentials/credential-file-io'
import {
  getAntigravityAccountService,
  getAntigravityAccountVaultPath
} from '../../../antigravity/accounts/native-account-host'
import type { AntigravityOutgoingQuotaHit } from '../../../antigravity/accounts/antigravity-quota-limit-usage'
import {
  AntigravityAccountsUnreadableError,
  readAntigravityUsageSnapshot,
  recordAntigravityUsageReading,
  resolvePromptFreeLogin,
  seedAntigravityCachedUsage,
  type AntigravityUsageLoginToken,
  type AntigravityUsageRecordResult,
  type AntigravityUsageSnapshot
} from '../../../antigravity/accounts/native-account-usage-reading'
import {
  readInactiveAntigravityAccounts,
  recordInactiveAntigravityUsageReadings,
  type InactiveAntigravityCandidatesSnapshot,
  type InactiveAntigravityUsageRecordInput
} from '../../../antigravity/accounts/native-account-inactive-usage'
import { sweepStaleInactiveAntigravityHomes } from './antigravity-inactive-homes'
import type { AntigravityAccountService } from '../../../antigravity/accounts/native-account-service'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../../wsl/discovery/wsl-default-distro'

export type AntigravityRecorderSnapshot = AntigravityUsageSnapshot & {
  readDirect?: (usageTarget?: RateLimitRuntimeTarget) => Promise<{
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
    limits: ProviderRateLimits | null,
    quotaHits?: readonly AntigravityOutgoingQuotaHit[] | null
  ): Promise<AntigravityAccountUsage[]>
  readInactiveCandidates?(
    target: RateLimitRuntimeTarget,
    signal?: AbortSignal
  ): Promise<InactiveAntigravityCandidatesSnapshot>
  readSavedLogin?<T>(
    target: RateLimitRuntimeTarget,
    id: string,
    read: () => Promise<T>
  ): Promise<T | null>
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
    seedCachedUsage: async (target, accountId, limits, quotaHits) =>
      (await service.runPromptFreeUsageOp(
        (deps) => seedAntigravityCachedUsage(deps, target, accountId, limits, quotaHits),
        'skip'
      )) ?? [],
    readInactiveCandidates: async (target, signal) =>
      (await service.runPromptFreeUsageOp(
        (deps) => readInactiveAntigravityAccounts(deps, target, signal),
        'parallel',
        signal
      )) ?? { activeAccountId: null, selectedAccountId: null, hasActiveLogin: false, accounts: [] },
    readSavedLogin: async (_target, id, read) => service.readSavedLogin(id, read),
    recordInactiveReadings: async (target, inputs) =>
      (await service.runPromptFreeUsageOp(
        (deps) => recordInactiveAntigravityUsageReadings(deps, target, inputs),
        inputs.some((input) => input.refreshedCredentials) ? 'parallel' : 'skip'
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
        const service = await getAntigravityAccountService(resolved.serviceTarget)
        throw new AntigravityAccountsUnreadableError(vault.error, service.savedAccounts)
      }
      const { serviceTarget } = resolved
      // Without a verified login, sample it only after the CLI and credentials pass preflight.
      const deferred = (
        existingService?: AntigravityAccountService,
        accounts: AntigravityAccountUsage[] = [],
        skipVaultRead = false
      ): AntigravityRecorderSnapshot => ({
        accounts,
        login: null,
        async readDirect(usageTarget) {
          if (
            signal?.aborted ||
            (usageTarget &&
              localAccountRuntimeTargetKey(usageTarget) !==
                localAccountRuntimeTargetKey(serviceTarget))
          ) {
            return null
          }
          const service = existingService ?? (await getAntigravityAccountService(serviceTarget))
          if (signal?.aborted) {
            return null
          }
          const recorder = createAntigravityAccountUsageRecorderForService(service)
          const direct = skipVaultRead
            ? await service.runPromptFreeUsageOp(
                (deps, persistVerified) =>
                  resolvePromptFreeLogin(
                    deps,
                    { accounts: [], selectedAccountId: null },
                    persistVerified,
                    signal
                  ),
                'parallel',
                signal
              )
            : await recorder.readSnapshot(serviceTarget, signal)
          const finish = recorder.finish
          recorder.finish = (_target, before, limits, finishSignal) =>
            finish(serviceTarget, before, limits, finishSignal)
          return signal?.aborted ? null : { login: direct?.login ?? null, recorder }
        }
      })
      if (vault.status === 'missing') {
        return deferred()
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
      if (saved === null) {
        return serviceTarget.runtime === 'wsl' ? deferred(service, [], true) : deferred()
      }
      if (saved && serviceTarget.runtime === 'wsl' && saved.login === null) {
        return deferred(service, saved.accounts)
      }
      return saved ?? { accounts: [], login: null }
    },
    async finish(target, before, limits, signal) {
      if (signal?.aborted) {
        return null
      }
      const resolved = await resolveVaultTarget(target)
      if (signal?.aborted) {
        return null
      }
      const vault = resolved && (await probeAntigravityUsageVault(resolved.vaultPath))
      if (signal?.aborted || vault?.status === 'error') {
        return null
      }
      if (!resolved) {
        return { switched: false, account: null, accounts: [] }
      }
      // The login came from saved accounts, so compare it even if they were removed mid-fetch.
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
    async seedCachedUsage(target, accountId, limits, quotaHits) {
      const resolved = await resolveVaultTarget(target)
      if (!resolved || !(await credentialFileExists(resolved.vaultPath))) {
        return []
      }
      const service = await getAntigravityAccountService(resolved.serviceTarget)
      return createAntigravityAccountUsageRecorderForService(service).seedCachedUsage(
        resolved.serviceTarget,
        accountId,
        limits,
        quotaHits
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
    async readSavedLogin(target, id, read) {
      const resolved = await resolveVaultTarget(target)
      const service = resolved && (await getAntigravityAccountService(resolved.serviceTarget))
      return service?.readSavedLogin(id, read) ?? null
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
