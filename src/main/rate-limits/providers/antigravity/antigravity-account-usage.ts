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

export type AntigravityAccountUsageRecorder = {
  readSnapshot(
    target: RateLimitRuntimeTarget,
    signal?: AbortSignal,
    purpose?: 'accounts' | 'usage'
  ): Promise<AntigravityUsageSnapshot>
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
    async readSnapshot(target, signal, purpose = 'accounts') {
      if (signal?.aborted) {
        return { accounts: [], login: null }
      }
      const resolved = await resolveVaultTarget(target)
      // A direct agy login has no Orca vault. Verify it around the live read, never on roster sync.
      if (
        signal?.aborted ||
        !resolved ||
        ((purpose === 'accounts' || target.runtime === 'wsl') &&
          !(await credentialFileExists(resolved.vaultPath)))
      ) {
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
      if (
        signal?.aborted ||
        !resolved ||
        (target.runtime === 'wsl' && !(await credentialFileExists(resolved.vaultPath)))
      ) {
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
