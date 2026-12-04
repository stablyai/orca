import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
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
import type { AntigravityAccountService } from '../../../antigravity/native-account-service'
import {
  readStoredAntigravityQuotaEvidence,
  type AntigravityQuotaEvidence
} from '../../../antigravity/antigravity-quota-evidence'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../../wsl/discovery/wsl-default-distro'

export type AntigravityAccountUsageRecorder = {
  readSnapshot(
    target: RateLimitRuntimeTarget,
    signal?: AbortSignal
  ): Promise<AntigravityUsageSnapshot>
  readQuotaEvidence?(
    accountId: string,
    reading: ProviderRateLimits
  ): Promise<AntigravityQuotaEvidence | null>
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
): Required<AntigravityAccountUsageRecorder> {
  return {
    readQuotaEvidence: async (accountId, reading) =>
      (await service.runPromptFreeUsageOp((deps) =>
        readStoredAntigravityQuotaEvidence(deps, accountId, reading, Date.now)
      )) ?? null,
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
      )) ?? []
  }
}

/** Prompt-free recorder backed by the target's encrypted Antigravity vault; skips I/O when no vault exists. */
export function createAntigravityAccountUsageRecorder(): AntigravityAccountUsageRecorder {
  return {
    async readQuotaEvidence(accountId, reading) {
      if (!(await credentialFileExists(getAntigravityAccountVaultPath()))) {
        return null
      }
      const service = await getAntigravityAccountService({ runtime: 'host' })
      return createAntigravityAccountUsageRecorderForService(service).readQuotaEvidence(
        accountId,
        reading
      )
    },
    async readSnapshot(target, signal) {
      if (signal?.aborted) {
        return { accounts: [], login: null }
      }
      const resolved = await resolveVaultTarget(target)
      if (signal?.aborted || !resolved || !(await credentialFileExists(resolved.vaultPath))) {
        return { accounts: [], login: null }
      }
      if (signal?.aborted) {
        return { accounts: [], login: null }
      }
      const service = await getAntigravityAccountService(resolved.serviceTarget)
      return createAntigravityAccountUsageRecorderForService(service).readSnapshot(
        resolved.serviceTarget,
        signal
      )
    },
    async finish(target, before, limits, signal) {
      if (signal?.aborted) {
        return null
      }
      const resolved = await resolveVaultTarget(target)
      if (signal?.aborted || !resolved || !(await credentialFileExists(resolved.vaultPath))) {
        return { switched: false, account: null, accounts: [] }
      }
      if (signal?.aborted) {
        return null
      }
      const service = await getAntigravityAccountService(resolved.serviceTarget)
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
    }
  }
}
