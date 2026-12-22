import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { codexHomeStateKey } from '../homes/codex-home-state'
import {
  snapshotSettings,
  emptyPromotionPlan,
  planCodexSourceChange,
  previousResourceSource,
  recoverSourceChange,
  resourceReconciliationSnapshots,
  type CodexSettingsPromotionPlan
} from './config-settings-source-change'
import { observeAgentStateFile } from '../codex-path-observation'
import { resolvePromotionWriteTarget } from './config-settings-promotion-write-target'
import { ConcurrentFileEditError } from '../../../filesystem/concurrent-file-edit-guard'
import { writeTomlConfigAtomically } from '../toml/config-toml-atomic-write'
import { resolvesIntoWslShare } from '../../../wsl/filesystem/wsl-share-path-resolution'
import { getOrcaManagedCodexHomePath, getSystemCodexHomePath } from '../homes/codex-home-paths'
import { upsertPromotedSettingsInContent } from './codex-config-settings-upsert'
import { readPromotedSettingValuesFromContent } from '../toml/config-toml-promoted-setting-values'
import {
  getGuardedOperationHeldPath,
  recoverInterruptedGuardedFileOperation
} from '../../../filesystem/atomic-file-publication'
import {
  getCodexSettingsBaselinePath,
  isGuestCarryForwardEmpty,
  observeCodexSettingsBaseline,
  writeCodexSettingsBaseline,
  type CodexSettingsConflict
} from './config-settings-baseline'
import { collectPromotionChanges } from './config-settings-promotion-changes'
import { extractOrdinaryCodexSettings } from '../toml/config-toml-runtime-owned-sections'
import {
  applyCodexRegistrationPromotions,
  planCodexRegistrationPromotion
} from './config-plugin-registration-promotion'
import { hasCodexRegistrationEntries } from '../toml/config-toml-plugin-registration-tables'
import {
  isCodexNativeSourceCheckPending,
  startCodexNativeSourceCheck
} from './codex-native-source-check'
import { migrateGuestCarryForward } from './codex-config-guest-carry-forward'
import type { CodexSettingsBaselineSnapshotOptions } from './config-settings-snapshot-options'
export type { CodexSettingsBaselineSnapshotOptions } from './config-settings-snapshot-options'

/** Snapshot only after a successful mirror so pending runtime changes remain promotable. */
export function snapshotCodexRuntimeSettingsBaseline(
  runtimeHomePath = getOrcaManagedCodexHomePath(),
  options: CodexSettingsBaselineSnapshotOptions = {}
): boolean {
  try {
    // An empty baseline lets the first Codex write be detected and promoted.
    const observation = observeAgentStateFile(join(runtimeHomePath, 'config.toml'))
    if (observation.kind === 'indeterminate') {
      throw observation.error
    }
    const runtimeConfig =
      options.publishedConfig ?? (observation.kind === 'present' ? observation.value : '')
    const source = options.systemHomePath ?? getSystemCodexHomePath()
    const baseline = options.existingBaseline ?? snapshotSettings(runtimeConfig, source, options)
    let expected = options.expectedBaseline ?? options.existingBaseline?.observed
    const snapshots = resourceReconciliationSnapshots(baseline, !!options.reconcileResources)
    for (const [index, snapshot] of snapshots.entries()) {
      if (index > 0) {
        options.reconcileResources?.()
      }
      expected = writeCodexSettingsBaseline(runtimeHomePath, snapshot, expected)
    }
    if (options.confirmNativeSource) {
      startCodexNativeSourceCheck(runtimeHomePath, options.confirmNativeSource)
    }
    return true
  } catch (error) {
    console.warn('[codex-settings-promotion] failed to snapshot settings baseline', error)
    return false
  }
}

export type CodexSettingsPromotionHomes = {
  runtimeHomePath: string
  systemHomePath: string
  /** A WSL distro's managed home, synced inside the distro; it receives no host resource links. */
  guestHome?: boolean
  /** Launch preparation refreshes resources only after the config handoff has completed. */
  syncResources?: boolean
}

function getHostPromotionHomes(): CodexSettingsPromotionHomes {
  return {
    runtimeHomePath: getOrcaManagedCodexHomePath(),
    systemHomePath: getSystemCodexHomePath()
  }
}

/** Promote runtime edits before the mirror overwrites them; the WSL helper supplies distro homes. */
export function promoteCodexRuntimeSettingsToSystem(
  homes?: CodexSettingsPromotionHomes
): CodexSettingsPromotionPlan | null {
  const promotionHomes = homes ?? getHostPromotionHomes()
  try {
    for (let attempt = 0; attempt < PUBLISH_ATTEMPTS; attempt++) {
      const plan = promoteCodexRuntimeSettingsToSystemUnsafe(promotionHomes)
      if (plan) {
        return { ...plan, systemHomePath: promotionHomes.systemHomePath }
      }
    }
    throw new ConcurrentFileEditError(join(promotionHomes.systemHomePath, 'config.toml'))
  } catch (error) {
    // Failed promotion must not block Codex launch.
    console.warn('[codex-settings-promotion] failed to promote runtime settings', error)
    return null
  }
}

const PUBLISH_ATTEMPTS = 3

/** Null when the user saved the source config after Orca read it; the caller redoes the pass. */
function promoteCodexRuntimeSettingsToSystemUnsafe(
  homes: CodexSettingsPromotionHomes
): CodexSettingsPromotionPlan | null {
  const { runtimeHomePath, systemHomePath } = homes
  const runtimeTomlPath = join(runtimeHomePath, 'config.toml')
  const systemTomlPath = join(systemHomePath, 'config.toml')
  if (resolve(runtimeTomlPath) === resolve(systemTomlPath)) {
    return emptyPromotionPlan()
  }
  const read = (path: string, recover = false): string | null => {
    let file = observeAgentStateFile(path)
    if (file.kind === 'absent' && recover && read(getGuardedOperationHeldPath(path)) !== null) {
      recoverInterruptedGuardedFileOperation(path)
      file = observeAgentStateFile(path)
    }
    if (file.kind === 'indeterminate') {
      throw file.error
    }
    return file.kind === 'present' ? file.value : null
  }
  const runtimeConfig = read(runtimeTomlPath, true)
  // Scalars need a baseline to distinguish stale copies from new Codex edits.
  let baselineObservation = observeCodexSettingsBaseline(runtimeHomePath)
  if (baselineObservation.kind === 'absent') {
    read(getCodexSettingsBaselinePath(runtimeHomePath), true)
    baselineObservation = observeCodexSettingsBaseline(runtimeHomePath)
  }
  const stored = baselineObservation.kind === 'present' ? baselineObservation.baseline : null
  const baseline = stored
    ? recoverSourceChange(
        stored,
        runtimeConfig,
        (file) => read(join(runtimeHomePath, file)) !== null
      )
    : null
  // Rollback replaces the journal before removing the staged file. Reject a mixed snapshot.
  if (
    stored?.pendingSourceChange &&
    (read(getCodexSettingsBaselinePath(runtimeHomePath)) !== stored.observed ||
      read(runtimeTomlPath) !== runtimeConfig)
  ) {
    return null
  }
  const changedSource =
    baseline && (baseline.sourceHomeKey ?? '') !== codexHomeStateKey(systemHomePath)
  const knownNative =
    !changedSource &&
    baseline?.nativeSource === true &&
    !isCodexNativeSourceCheckPending(runtimeHomePath)
  // A host ~/.codex linked into a distro is that distro's file; resolved only when this pass can need it.
  const resolveHostSource = (): HostSource => {
    try {
      const target = resolvePromotionWriteTarget(systemTomlPath)
      return { writeTarget: target, guest: resolvesIntoWslShare(target.path) }
    } catch (error) {
      return { writeTarget: { error }, guest: false }
    }
  }
  // Without a trusted mark, resolve first so a guest source skips the native promotion reads.
  const hostSource = knownNative ? null : resolveHostSource()
  if (hostSource?.guest) {
    throw new CodexConfigLinkedIntoWslError(systemTomlPath)
  }
  if (runtimeConfig === null) {
    const absentPlan = {
      ...emptyPromotionPlan(),
      observedRuntimeConfig: null,
      expectedBaseline: baseline?.observed,
      resourceSourceHomeKey: previousResourceSource(baseline),
      resourceReconciliationPending: baseline?.resourceReconciliationPending,
      previousSource: changedSource ? baseline : undefined
    }
    return hostSource
      ? { ...absentPlan, nativeSource: 'path' in hostSource.writeTarget }
      : { ...absentPlan, nativeSource: true, confirmNativeSource: systemTomlPath }
  }
  if (baselineObservation.kind === 'indeterminate') {
    // An unreadable baseline cannot authorize mirroring over possible runtime edits.
    throw new Error('Codex settings baseline could not be read')
  }
  if (changedSource) {
    return planCodexSourceChange(baseline, runtimeConfig)
  }
  if (baseline?.guestCarryForward && !isGuestCarryForwardEmpty(baseline.guestCarryForward)) {
    // Redo the pass on the files this just rewrote; the next one finds nothing left to carry.
    migrateGuestCarryForward(runtimeHomePath, runtimeConfig, baseline, baseline.guestCarryForward)
    return null
  }
  const mirroredMcpServers = baseline?.mcpServers ?? new Set<string>()
  const mirroredMcpServerRoot = baseline?.mcpServerRoot ?? false
  const updates = new Map<string, string>()
  const conflicts = new Map<string, CodexSettingsConflict>()
  const runtimeValuesToPreserve = new Map<string, string | null>()
  let systemConfig: string | null = null
  if (baseline) {
    systemConfig = read(systemTomlPath)
    collectPromotionChanges({
      baseline,
      runtimeValues: readPromotedSettingValuesFromContent(runtimeConfig),
      systemValues: readPromotedSettingValuesFromContent(systemConfig ?? ''),
      updates,
      conflicts,
      runtimeValuesToPreserve
    })
  }
  // Registrations can promote before the first mirror because untracked tables are additions.
  const nothingToWrite =
    updates.size === 0 &&
    (!hasCodexRegistrationEntries(runtimeConfig) ||
      // A known native source's unchanged tables need no write, so no path lookup either.
      (knownNative &&
        systemConfig !== null &&
        systemConfig.trim() !== '' &&
        planCodexRegistrationPromotion(
          runtimeConfig,
          systemConfig,
          baseline?.registrations ?? new Map()
        ).length === 0))
  const clean = nothingToWrite && conflicts.size === 0 && runtimeValuesToPreserve.size === 0
  const pending = {
    resourceSourceHomeKey: baseline?.resourceSourceHomeKey,
    resourceReconciliationPending: baseline?.resourceReconciliationPending,
    conflicts,
    expectedBaseline: baseline?.observed,
    runtimeValuesToPreserve,
    mirroredMcpServers,
    mirroredMcpServerRoot,
    observedRuntimeConfig: runtimeConfig
  }
  if (clean && knownNative) {
    return { ...pending, nativeSource: true, confirmNativeSource: systemTomlPath }
  }
  const { writeTarget, guest } = hostSource ?? resolveHostSource()
  if (guest) {
    throw new CodexConfigLinkedIntoWslError(systemTomlPath)
  }
  const resolved = 'path' in writeTarget
  if (clean) {
    return { ...pending, nativeSource: resolved }
  }
  // An unresolvable ~/.codex link could lead into a distro; stall rather than write through it.
  if (!resolved) {
    throw writeTarget.error
  }
  const plan = { ...pending, nativeSource: true }
  if (nothingToWrite) {
    return plan
  }
  // A new home may later hold auth.json, so create it owner-only.
  mkdirSync(systemHomePath, { recursive: true, mode: 0o700 })
  // Dangling dotfile links may target a parent directory that does not exist yet.
  mkdirSync(dirname(writeTarget.path), { recursive: true, mode: 0o700 })
  // Read the target before reconstructing it; registration promotion can run without a baseline.
  const computedFrom = read(writeTarget.path)
  if (baseline && computedFrom !== systemConfig) {
    return null
  }
  // Seed missing or blank sources with all ordinary runtime settings so the next mirror retains them.
  const systemContent =
    computedFrom !== null && computedFrom.trim() !== ''
      ? computedFrom
      : extractOrdinaryCodexSettings(runtimeConfig)
  const withPromotedSettings = upsertPromotedSettingsInContent(systemContent, updates)
  // Plan against the seeded content to avoid appending registration tables already copied from runtime.
  const nextContent = applyCodexRegistrationPromotions(
    withPromotedSettings,
    planCodexRegistrationPromotion(
      runtimeConfig,
      withPromotedSettings,
      baseline?.registrations ?? new Map()
    )
  )
  if (nextContent === systemContent) {
    return plan
  }
  // Promotion never rotated the user's config.toml.bak; keep it that way.
  // Defense in depth: abort publish if ~/.codex retargeted or runtime changed since this pass read it.
  const isWriteTargetCurrent = (): boolean => {
    const current = resolveHostSource()
    const sameTarget =
      !current.guest &&
      'path' in current.writeTarget &&
      current.writeTarget.path === writeTarget.path
    if (
      !sameTarget ||
      (stored?.pendingSourceChange &&
        read(getCodexSettingsBaselinePath(runtimeHomePath)) !== stored.observed)
    ) {
      return false
    }
    return read(runtimeTomlPath) === runtimeConfig
  }
  if (
    !writeTomlConfigAtomically(writeTarget.path, nextContent, computedFrom, {
      backup: false,
      refuseWslTarget: true,
      isCurrent: isWriteTargetCurrent
    })
  ) {
    return null
  }
  return plan
}

type HostSource = { writeTarget: { path: string } | { error: unknown }; guest: boolean }

/** Stalls the pass: only a pass inside the distro may write a distro's file (never over \\wsl$). */
class CodexConfigLinkedIntoWslError extends Error {
  constructor(systemTomlPath: string) {
    super(
      `Codex settings sync paused: ${systemTomlPath} links into a WSL distro. Tab edits stay pending; edit that file in the distro or point ~/.codex at a Windows folder.`
    )
  }
}
