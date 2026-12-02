import { readMcpServerTomlOwnership } from '../toml/config-toml-mcp-servers'
import { join } from 'node:path'
import { observeAgentStateFileAsync } from '../codex-path-observation'
import { recoverGuardedFileAsync } from '../../../filesystem/guarded-file-publication-async'
import { runExclusivelyForRuntimeAndSystemTrustConfig } from '../../trust/hooks/codex-hook-trust-queue'
import {
  getLockedCodexTrustConfigPath,
  runExclusivelyForCodexTrustConfig
} from '../../trust/toml/codex-trust-config-mutation-queue'
import { resolveOrcaManagedCodexHomePath, getSystemCodexHomePath } from '../homes/codex-home-paths'
import {
  promoteCodexRuntimeSettingsToSystem,
  snapshotCodexRuntimeSettingsBaseline,
  type CodexSettingsPromotionHomes,
  type CodexSettingsPromotionPlan
} from './config-settings-promotion'
import { observeCodexSettingsBaselineAsync } from './config-settings-baseline'
import { getCodexConfigSyncStatusAsync, reportCodexConfigSyncOutcome } from './config-sync-stall'
import { preserveRuntimeConflictValues } from './codex-config-settings-preservation'
import { applyMeasuredRuntimeOwnedConfig } from './codex-config-runtime-owned-values'
import { codexDaemonSocketPathExceedsLimitAsync } from '../shared-server/codex-daemon-socket-path-guard'
import {
  guardSystemConfigForRuntimeMerge,
  prepareSystemConfigForFreshRuntimeMirror,
  prepareSystemConfigForRuntimeMirror,
  resolveCodexConfigMirrorHomes
} from './codex-config-mirror-source'
import { mergeSystemCodexConfigIntoRuntime } from './codex-config-mirror-merge'

import {
  ensureCodexDaemonSocketGuard,
  writeCodexDaemonSocketGuard,
  publishRuntimeConfig
} from './codex-runtime-config-write'

export function syncSystemConfigIntoManagedCodexHome(
  homes: CodexSettingsPromotionHomes = {
    runtimeHomePath: resolveOrcaManagedCodexHomePath(),
    systemHomePath: getSystemCodexHomePath()
  }
): Promise<boolean> {
  return runExclusivelyForRuntimeAndSystemTrustConfig(
    homes.runtimeHomePath,
    () => mirrorSystemConfig(homes),
    join(homes.systemHomePath, 'config.toml')
  )
}

async function mirrorSystemConfig(homes: CodexSettingsPromotionHomes): Promise<boolean> {
  const result = await mirrorSystemConfigIntoManagedCodexHome(homes)
  if (!result.ran) {
    // Apply the daemon guard even on mirror stalls so long home paths can still launch Codex.
    await ensureCodexDaemonSocketGuard(homes.runtimeHomePath)
  }
  return result.complete
}

/** A baseline failure prevents reuse without changing when the daemon guard is owed. */
async function mirrorSystemConfigIntoManagedCodexHome(homes: CodexSettingsPromotionHomes): Promise<{
  ran: boolean
  complete: boolean
}> {
  // Promote in-chat changes before mirroring ~/.codex or this pass would revert them.
  const promotionPlan = await promoteCodexRuntimeSettingsToSystem(homes)
  if (!promotionPlan) {
    // Preserve runtime/baseline for retry; promotion failures must report stalls without clearing the latch.
    const stalledStatus = await getCodexConfigSyncStatusAsync(homes)
    if (stalledStatus.state === 'stalled') {
      reportCodexConfigSyncOutcome(homes.runtimeHomePath, stalledStatus)
    }
    return { ran: false, complete: false }
  }
  let mirrorResult: CodexConfigMirrorResult
  try {
    mirrorResult = await syncSystemConfigIntoManagedCodexHomeUnsafe(homes, promotionPlan)
  } catch (error) {
    // Latch mirror failures too, so the user sees their cause without repeated generic logging.
    reportCodexConfigSyncOutcome(
      homes.runtimeHomePath,
      await getCodexConfigSyncStatusAsync(homes),
      error
    )
    return { ran: false, complete: false }
  }
  if (mirrorResult.status === 'refused-indeterminate') {
    // Keep the baseline unchanged on indeterminate reads so unmirrored changes can retry.
    reportCodexConfigSyncOutcome(
      homes.runtimeHomePath,
      await getCodexConfigSyncStatusAsync(homes),
      mirrorResult.error
    )
    return { ran: false, complete: false }
  }
  if (mirrorResult.status === 'superseded') {
    // Keep the baseline: it must describe a config this pass published. The guard is still owed.
    return { ran: false, complete: false }
  }
  // The WSL guest reports the status it reads after the pass instead.
  if (!homes.guestHome) {
    reportCodexConfigSyncOutcome(homes.runtimeHomePath, await getCodexConfigSyncStatusAsync(homes))
  }
  if (mirrorResult.status === 'skipped-missing-source') {
    // Bootstrap seeded homes only; advancing an existing baseline would strand unmirrored changes.
    const seeded =
      (await observeCodexSettingsBaselineAsync(homes.runtimeHomePath)).kind !== 'present'
    const complete =
      !seeded ||
      (await snapshotCodexRuntimeSettingsBaseline(homes.runtimeHomePath, {
        ...promotionPlan,
        expectedRuntimeRaw: mirrorResult.runtimeRaw
      }))
    return { ran: true, complete }
  }
  // Advance the baseline only after mirroring so unpromoted changes remain eligible for retry.
  const complete = await snapshotCodexRuntimeSettingsBaseline(homes.runtimeHomePath, {
    ...promotionPlan,
    expectedRuntimeRaw: mirrorResult.runtimeRaw,
    conflicts: new Map(
      [...promotionPlan.conflicts].filter(([key]) => mirrorResult.preservedConflictKeys.has(key))
    ),
    // Missing marketplace/plugin tables in later source configs now count as removals.
    mirroredRegistrations: true,
    mirroredMcpServers: mirrorResult.mirroredMcpServerNames,
    mirroredMcpServerRoot: mirrorResult.mirroredMcpServerRoot
  })
  return { ran: true, complete }
}

/** One-way refresh for retained PTYs; promoting stale settings from this retired home could overwrite live config. */
export function syncSystemConfigIntoLegacySharedCodexHome(
  homes: CodexSettingsPromotionHomes = {
    runtimeHomePath: resolveOrcaManagedCodexHomePath(),
    systemHomePath: getSystemCodexHomePath()
  }
): Promise<void> {
  const runtimeConfigPath = join(homes.runtimeHomePath, 'config.toml')
  return runExclusivelyForCodexTrustConfig(runtimeConfigPath, (target) =>
    syncLegacySharedConfig(homes, target)
  )
}

async function syncLegacySharedConfig(
  homes: CodexSettingsPromotionHomes,
  runtimeConfigPath: string
): Promise<void> {
  await recoverGuardedFileAsync(runtimeConfigPath)
  const systemConfigObservation = await observeAgentStateFileAsync(
    join(homes.systemHomePath, 'config.toml')
  )
  if (systemConfigObservation.kind === 'indeterminate') {
    throw systemConfigObservation.error
  }
  const rawSystemConfig =
    systemConfigObservation.kind === 'present' ? systemConfigObservation.value : ''
  const runtimeConfigObservation = await observeAgentStateFileAsync(runtimeConfigPath)
  if (runtimeConfigObservation.kind === 'indeterminate') {
    throw runtimeConfigObservation.error
  }
  const runtimeConfigBeforeMirror =
    runtimeConfigObservation.kind === 'present' ? runtimeConfigObservation.value : null
  const daemonGuarded = await codexDaemonSocketPathExceedsLimitAsync(homes.runtimeHomePath)
  // A missing cloud-synced source does not prove the user cleared config.
  let mirroredRuntimeConfig = runtimeConfigBeforeMirror ?? ''
  if (rawSystemConfig.trim() !== '') {
    const realHomes = await resolveCodexConfigMirrorHomes(homes)
    mirroredRuntimeConfig =
      runtimeConfigBeforeMirror !== null
        ? mergeSystemCodexConfigIntoRuntime(
            runtimeConfigBeforeMirror,
            guardSystemConfigForRuntimeMerge(
              prepareSystemConfigForRuntimeMirror(
                rawSystemConfig,
                realHomes.system,
                realHomes.runtime
              ),
              homes.runtimeHomePath,
              daemonGuarded
            ),
            realHomes,
            ...(await readLegacySharedHomeMcpOwnership(homes.runtimeHomePath))
          )
        : prepareSystemConfigForFreshRuntimeMirror(
            rawSystemConfig,
            realHomes.system,
            realHomes.runtime
          )
  }
  const nextRuntimeConfig = applyMeasuredRuntimeOwnedConfig(
    mirroredRuntimeConfig,
    homes.runtimeHomePath,
    runtimeConfigBeforeMirror,
    daemonGuarded
  )
  if ((runtimeConfigBeforeMirror ?? '') === nextRuntimeConfig) {
    return
  }
  // Compare before replacement so concurrent trust writes from retained Codex processes win.
  await publishRuntimeConfig(runtimeConfigPath, runtimeConfigBeforeMirror, nextRuntimeConfig)
}

// The last baseline identifies system-owned MCP servers; never advance it during this one-way refresh.
async function readLegacySharedHomeMcpOwnership(
  runtimeHomePath: string
): Promise<[mirroredMcpServerNames: ReadonlySet<string>, mirroredMcpServerRoot: boolean]> {
  const observation = await observeCodexSettingsBaselineAsync(runtimeHomePath)
  if (observation.kind === 'indeterminate') {
    throw new Error('Codex settings baseline could not be read')
  }
  return observation.kind === 'present'
    ? [observation.baseline.mcpServers, observation.baseline.mcpServerRoot]
    : [new Set(), true]
}

type CodexConfigMirrorResult =
  | { status: 'skipped-missing-source'; runtimeRaw: string | null }
  | { status: 'superseded' }
  | { status: 'refused-indeterminate'; error: unknown }
  | {
      status: 'mirrored'
      runtimeRaw: string | null
      preservedConflictKeys: ReadonlySet<string>
      mirroredMcpServerNames: ReadonlySet<string>
      mirroredMcpServerRoot: boolean
    }

async function syncSystemConfigIntoManagedCodexHomeUnsafe(
  homes: CodexSettingsPromotionHomes,
  promotionPlan: CodexSettingsPromotionPlan
): Promise<CodexConfigMirrorResult> {
  const { runtimeHomePath, systemHomePath, guestHome } = homes
  const systemConfigPath = getLockedCodexTrustConfigPath(join(systemHomePath, 'config.toml'))
  const runtimeConfigPath = getLockedCodexTrustConfigPath(join(runtimeHomePath, 'config.toml'))
  // Distinguish unavailable paths from absent ones to avoid replacing an unreadable runtime as fresh.
  const systemConfigObservation = await observeAgentStateFileAsync(systemConfigPath)
  if (systemConfigObservation.kind === 'indeterminate') {
    return { status: 'refused-indeterminate', error: systemConfigObservation.error }
  }
  const runtimeConfigObservation = await observeAgentStateFileAsync(runtimeConfigPath)
  if (runtimeConfigObservation.kind === 'indeterminate') {
    return { status: 'refused-indeterminate', error: runtimeConfigObservation.error }
  }
  const runtimeConfigExists = runtimeConfigObservation.kind === 'present'
  const runtimeRaw = runtimeConfigExists ? runtimeConfigObservation.value : null
  if (promotionPlan.runtimeRaw !== undefined && promotionPlan.runtimeRaw !== runtimeRaw) {
    return { status: 'superseded' }
  }
  const rawSystemConfig =
    systemConfigObservation.kind === 'present' ? systemConfigObservation.value : ''
  // Missing/blank cloud-synced configs may be unhydrated; preserve existing runtime settings.
  if (rawSystemConfig.trim() === '') {
    const guarded = await writeCodexDaemonSocketGuard(runtimeHomePath, runtimeRaw)
    return runtimeConfigExists
      ? { status: 'skipped-missing-source', runtimeRaw: guarded }
      : {
          status: 'mirrored',
          runtimeRaw: guarded,
          preservedConflictKeys: new Set(),
          mirroredMcpServerNames: new Set(),
          mirroredMcpServerRoot: false
        }
  }

  const realHomes = await resolveCodexConfigMirrorHomes(homes)
  const resourceLinkHome = guestHome ? undefined : realHomes.runtime
  if (!runtimeConfigExists) {
    const freshRuntimeConfig = applyMeasuredRuntimeOwnedConfig(
      prepareSystemConfigForFreshRuntimeMirror(rawSystemConfig, realHomes.system, resourceLinkHome),
      runtimeHomePath,
      null,
      await codexDaemonSocketPathExceedsLimitAsync(runtimeHomePath)
    )
    const ownership = readMcpServerTomlOwnership(freshRuntimeConfig)
    if (!(await publishRuntimeConfig(runtimeConfigPath, null, freshRuntimeConfig))) {
      return { status: 'superseded' }
    }
    return {
      status: 'mirrored',
      runtimeRaw: freshRuntimeConfig,
      preservedConflictKeys: new Set(),
      mirroredMcpServerNames: ownership.names,
      mirroredMcpServerRoot: ownership.ownsRoot
    }
  }

  const daemonGuarded = await codexDaemonSocketPathExceedsLimitAsync(runtimeHomePath)
  const systemConfig = guardSystemConfigForRuntimeMerge(
    prepareSystemConfigForRuntimeMirror(rawSystemConfig, realHomes.system, resourceLinkHome),
    runtimeHomePath,
    daemonGuarded
  )
  const { names: mirroredMcpServerNames, ownsRoot: mirroredMcpServerRoot } =
    readMcpServerTomlOwnership(systemConfig)
  // Reuse the observed snapshot rather than mixing reads across path-state changes.
  const runtimeConfig = runtimeConfigObservation.value
  const preserved = preserveRuntimeConflictValues(
    mergeSystemCodexConfigIntoRuntime(
      runtimeConfig,
      systemConfig,
      realHomes,
      promotionPlan.mirroredMcpServers,
      promotionPlan.mirroredMcpServerRoot
    ),
    promotionPlan.runtimeValuesToPreserve
  )
  const nextRuntimeConfig = applyMeasuredRuntimeOwnedConfig(
    preserved.content,
    runtimeHomePath,
    runtimeConfig,
    daemonGuarded
  )
  // Why: hook passes on the trust worker write this file too; a save made since this read wins,
  // and the next pass merges again.
  if (
    nextRuntimeConfig !== runtimeConfig &&
    !(await publishRuntimeConfig(runtimeConfigPath, runtimeConfig, nextRuntimeConfig))
  ) {
    return { status: 'superseded' }
  }
  return {
    status: 'mirrored',
    runtimeRaw: nextRuntimeConfig,
    preservedConflictKeys: preserved.keys,
    mirroredMcpServerNames,
    mirroredMcpServerRoot
  }
}
