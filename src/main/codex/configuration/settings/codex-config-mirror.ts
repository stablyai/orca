import { readMcpServerTomlOwnership } from '../toml/config-toml-mcp-servers'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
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
  editStoredCodexBaseline,
  observeCodexSettingsBaseline,
  getCodexSettingsBaselinePath,
  readCodexSettingsBaseline,
  recordMirroredCodexPermissions,
  recordToolApprovalsAhead
} from './config-settings-baseline'
import { getCodexConfigSyncStatus, reportCodexConfigSyncOutcome } from './config-sync-stall'
import { preserveRuntimeConflictValues } from './codex-config-settings-preservation'
import {
  applyMeasuredRuntimeOwnedConfig,
  applyRuntimeOwnedConfig
} from './codex-config-runtime-owned-values'
import { codexDaemonSocketPathExceedsLimit } from '../shared-server/codex-daemon-socket-path-guard'
import {
  guardSystemConfigForRuntimeMerge,
  prepareSystemConfigForFreshRuntimeMirror,
  prepareSystemConfigForRuntimeMirror,
  resolveCodexConfigMirrorHomes
} from './codex-config-mirror-source'
import { mergeSystemCodexConfigIntoRuntime } from './codex-config-mirror-merge'
import {
  readMirroredToolApprovals,
  readToolApprovalHeaders,
  withoutToolApprovals
} from './codex-config-tool-approvals'
import {
  getLegacySharedHomeOwnership,
  mergeSystemConfigIntoLegacySharedConfig
} from './codex-config-legacy-shared-merge'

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
    const status = getCodexConfigSyncStatus(homes)
    reportCodexConfigSyncOutcome(homes.runtimeHomePath, status, mirrorResult.error)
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
      !seeded || snapshotCodexRuntimeSettingsBaseline(homes.runtimeHomePath, promotionPlan)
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
    mirroredRefusals: mirrorResult.mirroredRefusals,
    mirroredToolApprovals: mirrorResult.mirroredToolApprovals,
    previousToolApprovals: promotionPlan.mirroredToolApprovals
  })
  return { ran: true, complete }
}

/** What to copy from ~/.codex: new approvals wait for a later pass if they cannot be recorded first. */
function recordSystemToolApprovals(
  runtimeHomePath: string,
  systemConfig: string,
  previous: ReadonlySet<string> | null | undefined
): { systemConfig: string; providedToolApprovals: ReadonlySet<string> | null } {
  const provided = readToolApprovalHeaders(systemConfig)
  if (provided && previous && provided.isSubsetOf(previous)) {
    return { systemConfig, providedToolApprovals: provided }
  }
  try {
    if (editStoredCodexBaseline(runtimeHomePath, recordToolApprovalsAhead(previous, provided))) {
      return { systemConfig, providedToolApprovals: provided }
    }
  } catch (error) {
    console.warn('[codex-config] Failed to record Codex tool approvals:', error)
  }
  if (!provided) {
    throw new Error('Codex tool approvals could not be recorded')
  }
  const recorded = provided.intersection(previous ?? new Set())
  return {
    systemConfig: withoutToolApprovals(systemConfig, recorded),
    providedToolApprovals: recorded
  }
}

export function ensureCodexDaemonSocketGuard(runtimeHomePath: string): void {
  try {
    const observation = observeAgentStateFile(join(runtimeHomePath, 'config.toml'))
    if (observation.kind !== 'indeterminate') {
      const content = observation.kind === 'present' ? observation.value : null
      writeDaemonSocketGuard(runtimeHomePath, content)
    }
  } catch (error) {
    console.warn('[codex-config] Failed to apply the Codex daemon socket guard:', error)
  }
}

function writeDaemonSocketGuard(runtimeHomePath: string, runtimeConfig: string | null): boolean {
  const guarded = applyRuntimeOwnedConfig(runtimeConfig ?? '', runtimeHomePath, runtimeConfig)
  if (guarded !== (runtimeConfig ?? '')) {
    return writeFileAtomicallyIfUnchanged(
      join(runtimeHomePath, 'config.toml'),
      runtimeConfig,
      guarded,
      RUNTIME_CONFIG_WRITE
    )
  }
  return true
}

/** One-way refresh for retained PTYs; promoting stale settings from this retired home could overwrite live config. */
export function syncSystemConfigIntoLegacySharedCodexHome(
  homes: CodexSettingsPromotionHomes
): void {
  const runtimeConfigPath = join(homes.runtimeHomePath, 'config.toml')
  for (const path of [runtimeConfigPath, getCodexSettingsBaselinePath(homes.runtimeHomePath)]) {
    recoverInterruptedGuardedFileOperation(path)
  }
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
  let recordPermissions: ReturnType<typeof recordMirroredCodexPermissions> | null = null
  if (rawSystemConfig.trim() !== '') {
    const ownership = getLegacySharedHomeOwnership(
      observeCodexSettingsBaseline(homes.runtimeHomePath)
    )
    const { systemConfig, providedToolApprovals } = recordSystemToolApprovals(
      homes.runtimeHomePath,
      rawSystemConfig,
      ownership.toolApprovals
    )
    const { content, mirroredRefusals } = mergeSystemConfigIntoLegacySharedConfig(
      runtimeConfigBeforeMirror,
      systemConfig,
      resolveCodexConfigMirrorHomes(homes),
      ownership,
      daemonGuarded
    )
    mirroredRuntimeConfig = content
    const toolApprovals = readMirroredToolApprovals(
      providedToolApprovals,
      content,
      ownership.toolApprovals
    )
    if (
      ownership.recorded &&
      (ownership.refusals.symmetricDifference(mirroredRefusals).size > 0 ||
        !isDeepStrictEqual(ownership.toolApprovals, toolApprovals))
    ) {
      recordPermissions = recordMirroredCodexPermissions(
        mirroredRefusals,
        toolApprovals,
        ownership.toolApprovals
      )
    }
  }
  const nextRuntimeConfig = applyMeasuredRuntimeOwnedConfig(
    mirroredRuntimeConfig,
    homes.runtimeHomePath,
    runtimeConfigBeforeMirror,
    daemonGuarded
  )
  // Compare before replacement so concurrent trust writes from retained Codex processes win.
  const published =
    (runtimeConfigBeforeMirror ?? '') === nextRuntimeConfig ||
    writeFileAtomicallyIfUnchanged(
      runtimeConfigPath,
      runtimeConfigBeforeMirror,
      nextRuntimeConfig,
      RUNTIME_CONFIG_WRITE
    )
  if (published && recordPermissions) {
    editStoredCodexBaseline(homes.runtimeHomePath, recordPermissions)
  }
}

type CodexConfigMirrorResult =
  | { status: 'skipped-missing-source' }
  | { status: 'superseded' }
  | { status: 'refused-indeterminate'; error: unknown }
  | {
      status: 'mirrored'
      preservedConflictKeys: ReadonlySet<string>
      mirroredMcpServerNames: ReadonlySet<string>
      mirroredMcpServerRoot: boolean
      mirroredRefusals: ReadonlySet<string>
      mirroredToolApprovals: ReadonlySet<string> | null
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
  // Refuse to mirror over a runtime save that landed after promotion read it; the next pass promotes it first.
  if (
    promotionPlan.observedRuntimeConfig !== undefined &&
    runtimeConfig !== promotionPlan.observedRuntimeConfig
  ) {
    return { status: 'superseded' }
  }
  const rawSystemConfig =
    systemConfigObservation.kind === 'present' ? systemConfigObservation.value : ''
  // Missing/blank cloud-synced configs may be unhydrated; preserve existing runtime settings.
  if (rawSystemConfig.trim() === '') {
    if (!writeDaemonSocketGuard(runtimeHomePath, runtimeConfig)) {
      return { status: 'superseded' }
    }
    return runtimeConfig !== null
      ? { status: 'skipped-missing-source' }
      : {
          status: 'mirrored',
          preservedConflictKeys: new Set(),
          mirroredMcpServerNames: new Set(),
          mirroredMcpServerRoot: false,
          mirroredRefusals: new Set(),
          mirroredToolApprovals: new Set()
        }
  }

  const { systemConfig: sourceConfig, providedToolApprovals } = recordSystemToolApprovals(
    runtimeHomePath,
    rawSystemConfig,
    promotionPlan.mirroredToolApprovals
  )
  const realHomes = resolveCodexConfigMirrorHomes(homes)
  const resourceLinkHome = guestHome ? undefined : realHomes.runtime
  if (runtimeConfig === null) {
    const fresh = prepareSystemConfigForFreshRuntimeMirror(
      sourceConfig,
      realHomes.system,
      resourceLinkHome
    )
    const freshRuntimeConfig = applyRuntimeOwnedConfig(fresh.content, runtimeHomePath, null)
    const ownership = readMcpServerTomlOwnership(freshRuntimeConfig)
    const published = writeFileAtomicallyIfUnchanged(
      runtimeConfigPath,
      null,
      freshRuntimeConfig,
      RUNTIME_CONFIG_WRITE
    )
    return published
      ? {
          status: 'mirrored',
          preservedConflictKeys: new Set(),
          mirroredMcpServerNames: ownership.names,
          mirroredMcpServerRoot: ownership.ownsRoot,
          mirroredRefusals: fresh.mirroredRefusals,
          mirroredToolApprovals: readMirroredToolApprovals(providedToolApprovals, fresh.content)
        }
      : { status: 'superseded' }
  }

  const daemonGuarded = codexDaemonSocketPathExceedsLimit(runtimeHomePath)
  const systemConfig = guardSystemConfigForRuntimeMerge(
    prepareSystemConfigForRuntimeMirror(sourceConfig, realHomes.system, resourceLinkHome),
    runtimeHomePath,
    daemonGuarded
  )
  const { names: mirroredMcpServerNames, ownsRoot: mirroredMcpServerRoot } =
    readMcpServerTomlOwnership(systemConfig)
  const merged = mergeSystemCodexConfigIntoRuntime(
    runtimeConfig,
    systemConfig,
    realHomes,
    promotionPlan.mirroredMcpServers,
    promotionPlan.mirroredMcpServerRoot,
    promotionPlan.mirroredRefusals,
    promotionPlan.mirroredToolApprovals
  )
  const preserved = preserveRuntimeConflictValues(
    merged.content,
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
  const published =
    nextRuntimeConfig === runtimeConfig ||
    writeFileAtomicallyIfUnchanged(
      runtimeConfigPath,
      runtimeConfig,
      nextRuntimeConfig,
      RUNTIME_CONFIG_WRITE
    )
  return published
    ? {
        status: 'mirrored',
        preservedConflictKeys: preserved.keys,
        mirroredMcpServerNames,
        mirroredMcpServerRoot,
        mirroredRefusals: merged.mirroredRefusals,
        mirroredToolApprovals: readMirroredToolApprovals(
          providedToolApprovals,
          merged.content,
          promotionPlan.mirroredToolApprovals
        )
      }
    : { status: 'superseded' }
}
