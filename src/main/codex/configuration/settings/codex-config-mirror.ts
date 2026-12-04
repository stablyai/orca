import { join } from 'node:path'
import { observeAgentStateFile } from '../codex-path-observation'
import {
  recoverInterruptedGuardedFileOperation,
  writeFileAtomicallyIfUnchanged
} from '../../../filesystem/atomic-file-publication'
import { getOrcaManagedCodexHomePath, getSystemCodexHomePath } from '../homes/codex-home-paths'
import {
  promoteCodexRuntimeSettingsToSystem,
  snapshotCodexRuntimeSettingsBaseline,
  type CodexSettingsPromotionHomes,
  type CodexSettingsPromotionPlan
} from './config-settings-promotion'
import {
  matchesObservedCodexSettingsBaseline,
  observeCodexSettingsBaseline,
  readCodexSettingsBaseline
} from './config-settings-baseline'
import { getCodexConfigSyncStatus, reportCodexConfigSyncOutcome } from './config-sync-stall'
import {
  applyMeasuredRuntimeOwnedConfig,
  applyRuntimeOwnedConfig
} from './codex-config-runtime-owned-values'
import { codexDaemonSocketPathExceedsLimit } from '../shared-server/codex-daemon-socket-path-guard'
import { resolveCodexConfigMirrorHomes } from './codex-config-mirror-source'
import {
  buildFreshRuntimeConfigFromSystem,
  buildLegacySharedRuntimeConfig,
  buildMergedRuntimeConfigFromSystem
} from './codex-config-mirror-merge'

// Mirrored MCP environment tokens require owner-only writes.
const RUNTIME_CONFIG_WRITE = { mode: 0o600 } as const

export function syncSystemConfigIntoManagedCodexHome(
  homes: CodexSettingsPromotionHomes = {
    runtimeHomePath: getOrcaManagedCodexHomePath(),
    systemHomePath: getSystemCodexHomePath()
  }
): boolean {
  const result = mirrorSystemConfigIntoManagedCodexHome(homes)
  if (!result.ran) {
    // Apply the daemon guard even on mirror stalls so long home paths can still launch Codex.
    ensureCodexDaemonSocketGuard(homes.runtimeHomePath)
  }
  return result.complete
}

/** A baseline failure prevents reuse without changing when the daemon guard is owed. */
function mirrorSystemConfigIntoManagedCodexHome(homes: CodexSettingsPromotionHomes): {
  ran: boolean
  complete: boolean
} {
  // Promote in-chat changes before mirroring ~/.codex or this pass would revert them.
  const promotionPlan = promoteCodexRuntimeSettingsToSystem(homes)
  if (!promotionPlan) {
    // Preserve runtime/baseline for retry; promotion failures must report stalls without clearing the latch.
    const stalledStatus = getCodexConfigSyncStatus(homes)
    if (stalledStatus.state === 'stalled') {
      reportCodexConfigSyncOutcome(homes.runtimeHomePath, stalledStatus)
    }
    return { ran: false, complete: false }
  }
  let mirrorResult: CodexConfigMirrorResult
  try {
    mirrorResult = syncSystemConfigIntoManagedCodexHomeUnsafe(homes, promotionPlan)
  } catch (error) {
    // Latch mirror failures too, so the user sees their cause without repeated generic logging.
    reportCodexConfigSyncOutcome(homes.runtimeHomePath, getCodexConfigSyncStatus(homes), error)
    return { ran: false, complete: false }
  }
  if (mirrorResult.status === 'refused-indeterminate') {
    // Keep the baseline unchanged on indeterminate reads so unmirrored changes can retry.
    reportCodexConfigSyncOutcome(
      homes.runtimeHomePath,
      getCodexConfigSyncStatus(homes),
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
    reportCodexConfigSyncOutcome(homes.runtimeHomePath, getCodexConfigSyncStatus(homes))
  }
  if (mirrorResult.status === 'skipped-missing-source') {
    // Bootstrap seeded homes only; advancing an existing baseline would strand unmirrored changes.
    const seeded = !readCodexSettingsBaseline(homes.runtimeHomePath)
    const complete =
      !seeded ||
      snapshotCodexRuntimeSettingsBaseline(homes.runtimeHomePath, {
        ...promotionPlan,
        runtimeConfig: mirrorResult.runtimeConfig,
        publishedRuntime: mirrorResult.wroteRuntime
      })
    return { ran: true, complete }
  }
  // Advance the baseline only after mirroring so unpromoted changes remain eligible for retry.
  const complete = snapshotCodexRuntimeSettingsBaseline(homes.runtimeHomePath, {
    ...promotionPlan,
    conflicts: new Map(
      [...promotionPlan.conflicts].filter(([key]) => mirrorResult.preservedConflictKeys.has(key))
    ),
    // Missing marketplace/plugin tables in later source configs now count as removals.
    mirroredRegistrations: true,
    mirroredMcpServers: mirrorResult.mirroredMcpServerNames,
    mirroredMcpServerRoot: mirrorResult.mirroredMcpServerRoot,
    runtimeConfig: mirrorResult.runtimeConfig,
    publishedRuntime: mirrorResult.wroteRuntime
  })
  return { ran: true, complete }
}

export function ensureCodexDaemonSocketGuard(runtimeHomePath: string): void {
  try {
    const observation = observeAgentStateFile(join(runtimeHomePath, 'config.toml'))
    if (observation.kind !== 'indeterminate') {
      writeDaemonSocketGuard(
        runtimeHomePath,
        observation.kind === 'present' ? observation.value : null
      )
    }
  } catch (error) {
    console.warn('[codex-config] Failed to apply the Codex daemon socket guard:', error)
  }
}

function writeDaemonSocketGuard(
  runtimeHomePath: string,
  runtimeConfig: string | null
): { written: boolean; content: string } {
  const content = applyRuntimeOwnedConfig(runtimeConfig ?? '', runtimeHomePath, runtimeConfig)
  const written =
    content === (runtimeConfig ?? '') ||
    writeFileAtomicallyIfUnchanged(
      join(runtimeHomePath, 'config.toml'),
      runtimeConfig,
      content,
      RUNTIME_CONFIG_WRITE
    )
  return { written, content }
}

/** One-way refresh for retained PTYs; promoting stale settings from this retired home could overwrite live config. */
export function syncSystemConfigIntoLegacySharedCodexHome(
  homes: CodexSettingsPromotionHomes = {
    runtimeHomePath: getOrcaManagedCodexHomePath(),
    systemHomePath: getSystemCodexHomePath()
  }
): void {
  const runtimeConfigPath = join(homes.runtimeHomePath, 'config.toml')
  recoverInterruptedGuardedFileOperation(runtimeConfigPath)
  const systemConfigObservation = observeAgentStateFile(join(homes.systemHomePath, 'config.toml'))
  if (systemConfigObservation.kind === 'indeterminate') {
    throw systemConfigObservation.error
  }
  const rawSystemConfig =
    systemConfigObservation.kind === 'present' ? systemConfigObservation.value : ''
  const runtimeConfigObservation = observeAgentStateFile(runtimeConfigPath)
  if (runtimeConfigObservation.kind === 'indeterminate') {
    throw runtimeConfigObservation.error
  }
  const runtimeConfigBeforeMirror =
    runtimeConfigObservation.kind === 'present' ? runtimeConfigObservation.value : null
  const daemonGuarded = codexDaemonSocketPathExceedsLimit(homes.runtimeHomePath)
  // A missing cloud-synced source does not prove the user cleared config.
  let mirroredRuntimeConfig = runtimeConfigBeforeMirror ?? ''
  if (rawSystemConfig.trim() !== '') {
    mirroredRuntimeConfig = buildLegacySharedRuntimeConfig(
      runtimeConfigBeforeMirror,
      rawSystemConfig,
      homes.runtimeHomePath,
      resolveCodexConfigMirrorHomes(homes),
      daemonGuarded,
      () => readLegacySharedHomeMcpOwnership(homes.runtimeHomePath)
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
  writeFileAtomicallyIfUnchanged(
    runtimeConfigPath,
    runtimeConfigBeforeMirror,
    nextRuntimeConfig,
    RUNTIME_CONFIG_WRITE
  )
}

// The last baseline identifies system-owned MCP servers; never advance it during this one-way refresh.
function readLegacySharedHomeMcpOwnership(
  runtimeHomePath: string
): [mirroredMcpServerNames: ReadonlySet<string>, mirroredMcpServerRoot: boolean] {
  const observation = observeCodexSettingsBaseline(runtimeHomePath)
  if (observation.kind === 'indeterminate') {
    throw new Error('Codex settings baseline could not be read')
  }
  return observation.kind === 'present'
    ? [observation.baseline.mcpServers, observation.baseline.mcpServerRoot]
    : [new Set(), true]
}

type CodexConfigMirrorResult =
  | { status: 'skipped-missing-source'; runtimeConfig: string; wroteRuntime: boolean }
  | { status: 'superseded' }
  | { status: 'refused-indeterminate'; error: unknown }
  | {
      status: 'mirrored'
      preservedConflictKeys: ReadonlySet<string>
      mirroredMcpServerNames: ReadonlySet<string>
      mirroredMcpServerRoot: boolean
      runtimeConfig: string
      wroteRuntime: boolean
    }

function syncSystemConfigIntoManagedCodexHomeUnsafe(
  homes: CodexSettingsPromotionHomes,
  promotionPlan: CodexSettingsPromotionPlan
): CodexConfigMirrorResult {
  const { runtimeHomePath, systemHomePath, guestHome } = homes
  const systemConfigPath = join(systemHomePath, 'config.toml')
  const runtimeConfigPath = join(runtimeHomePath, 'config.toml')
  // Distinguish unavailable paths from absent ones to avoid replacing an unreadable runtime as fresh.
  const systemConfigObservation = observeAgentStateFile(systemConfigPath)
  if (systemConfigObservation.kind === 'indeterminate') {
    return { status: 'refused-indeterminate', error: systemConfigObservation.error }
  }
  const runtimeConfigObservation = observeAgentStateFile(runtimeConfigPath)
  if (runtimeConfigObservation.kind === 'indeterminate') {
    return { status: 'refused-indeterminate', error: runtimeConfigObservation.error }
  }
  const runtimeConfig =
    runtimeConfigObservation.kind === 'present' ? runtimeConfigObservation.value : null
  // Refuse to mirror over a runtime save or baseline advance that landed after promotion read it.
  if (
    (promotionPlan.observedRuntimeConfig !== undefined &&
      runtimeConfig !== promotionPlan.observedRuntimeConfig) ||
    (promotionPlan.observedBaseline &&
      !matchesObservedCodexSettingsBaseline(runtimeHomePath, promotionPlan.observedBaseline))
  ) {
    return { status: 'superseded' }
  }
  const rawSystemConfig =
    systemConfigObservation.kind === 'present' ? systemConfigObservation.value : ''
  // Missing/blank cloud-synced configs may be unhydrated; preserve existing runtime settings.
  if (rawSystemConfig.trim() === '') {
    const guard = writeDaemonSocketGuard(runtimeHomePath, runtimeConfig)
    if (!guard.written) {
      return { status: 'superseded' }
    }
    const wroteRuntime = guard.content !== (runtimeConfig ?? '')
    return runtimeConfig !== null
      ? { status: 'skipped-missing-source', runtimeConfig: guard.content, wroteRuntime }
      : {
          status: 'mirrored',
          preservedConflictKeys: new Set(),
          mirroredMcpServerNames: new Set(),
          mirroredMcpServerRoot: false,
          runtimeConfig: guard.content,
          wroteRuntime
        }
  }

  const realHomes = resolveCodexConfigMirrorHomes(homes)
  const resourceLinkHome = guestHome ? undefined : realHomes.runtime
  const daemonGuarded = codexDaemonSocketPathExceedsLimit(runtimeHomePath)
  if (runtimeConfig === null) {
    const fresh = buildFreshRuntimeConfigFromSystem(
      rawSystemConfig,
      runtimeHomePath,
      realHomes,
      resourceLinkHome,
      daemonGuarded
    )
    if (
      !writeFileAtomicallyIfUnchanged(runtimeConfigPath, null, fresh.content, RUNTIME_CONFIG_WRITE)
    ) {
      return { status: 'superseded' }
    }
    return {
      status: 'mirrored',
      preservedConflictKeys: new Set(),
      mirroredMcpServerNames: fresh.mirroredMcpServerNames,
      mirroredMcpServerRoot: fresh.mirroredMcpServerRoot,
      runtimeConfig: fresh.content,
      wroteRuntime: true
    }
  }

  const merged = buildMergedRuntimeConfigFromSystem(
    runtimeConfig,
    rawSystemConfig,
    runtimeHomePath,
    realHomes,
    resourceLinkHome,
    daemonGuarded,
    promotionPlan
  )
  // Why: hook passes on the trust worker write this file too; a save made since this read wins,
  // and the next pass merges again.
  const wroteRuntime = merged.content !== runtimeConfig
  if (
    wroteRuntime &&
    !writeFileAtomicallyIfUnchanged(
      runtimeConfigPath,
      runtimeConfig,
      merged.content,
      RUNTIME_CONFIG_WRITE
    )
  ) {
    return { status: 'superseded' }
  }
  return {
    status: 'mirrored',
    preservedConflictKeys: merged.preservedConflictKeys,
    mirroredMcpServerNames: merged.mirroredMcpServerNames,
    mirroredMcpServerRoot: merged.mirroredMcpServerRoot,
    runtimeConfig: merged.content,
    wroteRuntime
  }
}
