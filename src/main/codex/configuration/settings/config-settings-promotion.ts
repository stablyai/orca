import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { observeAgentStateFile } from '../codex-path-observation'
import { resolvePromotionWriteTarget } from './config-settings-promotion-write-target'
import { ConcurrentFileEditError } from '../../../filesystem/concurrent-file-edit-guard'
import { writeTomlConfigAtomically } from '../toml/config-toml-atomic-write'
import { resolvesIntoWslShare } from '../../../wsl/filesystem/wsl-share-path-resolution'
import { getOrcaManagedCodexHomePath, getSystemCodexHomePath } from '../homes/codex-home-paths'
import { upsertPromotedSettingsInContent } from './codex-config-settings-upsert'
import {
  PROMOTED_STRUCTURED_KEYS,
  readPromotedSettingValuesFromContent
} from '../toml/config-toml-promoted-setting-values'
import { recoverInterruptedGuardedFileOperation } from '../../../filesystem/atomic-file-publication'
import {
  getCodexSettingsBaselinePath,
  isGuestCarryForwardEmpty,
  observeCodexSettingsBaseline,
  writeCodexSettingsBaseline,
  type CodexSettingsBaseline,
  type CodexSettingsConflict
} from './config-settings-baseline'
import { collectPromotionChanges } from './config-settings-promotion-changes'
import { extractOrdinaryCodexSettings } from '../toml/config-toml-runtime-owned-sections'
import {
  applyCodexRegistrationPromotions,
  planCodexRegistrationPromotion,
  readCodexRegistrationBaseline
} from './config-plugin-registration-promotion'
import { hasCodexRegistrationEntries } from '../toml/config-toml-plugin-registration-tables'
import {
  isCodexNativeSourceCheckPending,
  startCodexNativeSourceCheck
} from './codex-native-source-check'
import { withoutToolApprovals } from './codex-config-tool-approvals'
import { migrateGuestCarryForward } from './codex-config-guest-carry-forward'

export type CodexSettingsBaselineSnapshotOptions = {
  conflicts?: ReadonlyMap<string, CodexSettingsConflict>
  /** False for bootstrap baselines, which cannot establish canonical registration ownership. */
  mirroredRegistrations?: boolean
  /** Names copied from the canonical source in this mirror pass. */
  mirroredMcpServers?: ReadonlySet<string>
  mirroredMcpServerRoot?: boolean
  mirroredRefusals?: ReadonlySet<string>
  mirroredToolApprovals?: ReadonlySet<string> | null
  /** The record this pass started from. */
  previousToolApprovals?: ReadonlySet<string> | null
  nativeSource?: boolean
  /** Source config whose native-source mark this pass trusted without resolving it. */
  confirmNativeSource?: string
}

/** Snapshot only after a successful mirror so pending runtime changes remain promotable. */
export function snapshotCodexRuntimeSettingsBaseline(
  runtimeHomePath = getOrcaManagedCodexHomePath(),
  options: CodexSettingsBaselineSnapshotOptions = {}
): boolean {
  try {
    const runtimeTomlPath = join(runtimeHomePath, 'config.toml')
    // An empty baseline lets the first Codex write be detected and promoted.
    const observation = observeAgentStateFile(runtimeTomlPath)
    if (observation.kind === 'indeterminate') {
      throw observation.error
    }
    const runtimeConfig = observation.kind === 'present' ? observation.value : ''
    const conflicts = options.conflicts ?? new Map<string, CodexSettingsConflict>()
    const runtimeValues = readPromotedSettingValuesFromContent(runtimeConfig)
    const settings = new Map<string, string | null>()
    for (const key of PROMOTED_STRUCTURED_KEYS) {
      const value = runtimeValues.get(key)
      if (!conflicts.has(key) && !value?.multiline) {
        // Null distinguishes known absence from keys added by a later schema.
        settings.set(key, value?.raw ?? null)
      }
    }
    const baseline = {
      settings,
      conflicts,
      registrations: options.mirroredRegistrations
        ? readCodexRegistrationBaseline(runtimeConfig)
        : new Map(),
      mcpServers: options.mirroredMcpServers ?? new Set(),
      mcpServerRoot: options.mirroredMcpServerRoot ?? false,
      mirroredRefusals: options.mirroredRefusals ?? new Set(),
      mirroredToolApprovals: options.mirroredToolApprovals,
      nativeSource: options.nativeSource
    }
    // A snapshot retaken now could take in an unpromoted Codex save, so the next pass records it.
    if (!writeCodexSettingsBaseline(runtimeHomePath, baseline, options.previousToolApprovals)) {
      throw new ConcurrentFileEditError(getCodexSettingsBaselinePath(runtimeHomePath))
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
}

export type CodexSettingsPromotionPlan = {
  conflicts: ReadonlyMap<string, CodexSettingsConflict>
  runtimeValuesToPreserve: ReadonlyMap<string, string | null>
  /** MCP names the previous mirror copied from the canonical source. */
  mirroredMcpServers: ReadonlySet<string>
  mirroredMcpServerRoot: boolean
  /** Folder refusals the previous mirror copied from the canonical source. */
  mirroredRefusals: ReadonlySet<string>
  /** Tool approvals ~/.codex held at the previous mirror; absent when unknown. */
  mirroredToolApprovals?: ReadonlySet<string> | null
  /** A pass found ~/.codex outside any WSL distro; the baseline records it to skip that check later. */
  nativeSource?: boolean
  confirmNativeSource?: string
  /** Raw runtime config observed when this promotion plan was computed (null when absent). */
  observedRuntimeConfig?: string | null
}

/** Promote runtime edits before the mirror overwrites them; the WSL helper supplies distro homes. */
export function promoteCodexRuntimeSettingsToSystem(
  homes?: CodexSettingsPromotionHomes
): CodexSettingsPromotionPlan | null {
  const promotionHomes = homes ?? {
    runtimeHomePath: getOrcaManagedCodexHomePath(),
    systemHomePath: getSystemCodexHomePath()
  }
  try {
    for (let attempt = 0; attempt < PUBLISH_ATTEMPTS; attempt++) {
      const plan = promoteCodexRuntimeSettingsToSystemUnsafe(promotionHomes)
      if (plan) {
        return plan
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
  const runtime = observeAgentStateFile(runtimeTomlPath)
  if (runtime.kind === 'indeterminate') {
    // Throw to stall the mirror rather than overwrite unreadable runtime changes.
    throw runtime.error
  }
  // Scalars need a baseline to distinguish stale copies from new Codex edits.
  let observedBaseline = observeCodexSettingsBaseline(runtimeHomePath)
  if (observedBaseline.kind === 'absent') {
    // Retiring the native mark swaps the baseline aside; a quit mid-swap must not read as no baseline.
    recoverInterruptedGuardedFileOperation(getCodexSettingsBaselinePath(runtimeHomePath))
    observedBaseline = observeCodexSettingsBaseline(runtimeHomePath)
  }
  const knownNative =
    observedBaseline.kind === 'present' &&
    observedBaseline.baseline.nativeSource === true &&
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
  const checkedSource = knownNative ? null : resolveHostSource()
  if (checkedSource?.guest) {
    throw new CodexConfigLinkedIntoWslError(systemTomlPath)
  }
  const nativeSource = checkedSource
    ? { nativeSource: 'path' in checkedSource.writeTarget }
    : { nativeSource: true, confirmNativeSource: systemTomlPath }
  if (runtime.kind === 'absent') {
    return {
      ...emptyPromotionPlan(),
      mirroredToolApprovals:
        observedBaseline.kind === 'present'
          ? observedBaseline.baseline.mirroredToolApprovals
          : null,
      observedRuntimeConfig: null,
      ...nativeSource
    }
  }
  if (observedBaseline.kind === 'indeterminate') {
    // An unreadable baseline cannot authorize mirroring over possible runtime edits.
    throw new Error('Codex settings baseline could not be read')
  }
  const runtimeConfig = runtime.value
  const baseline = observedBaseline.kind === 'present' ? observedBaseline.baseline : null
  if (baseline?.guestCarryForward && !isGuestCarryForwardEmpty(baseline.guestCarryForward)) {
    // Redo the pass on the files this just rewrote; the next one finds nothing left to carry.
    migrateGuestCarryForward(runtimeHomePath, runtimeConfig, baseline, baseline.guestCarryForward)
    return null
  }
  const { systemConfig, updates, conflicts, runtimeValuesToPreserve } = collectRuntimeEdits(
    baseline,
    runtimeConfig,
    systemTomlPath
  )
  const pending = {
    conflicts,
    runtimeValuesToPreserve,
    mirroredMcpServers: baseline?.mcpServers ?? new Set<string>(),
    mirroredMcpServerRoot: baseline?.mcpServerRoot ?? false,
    mirroredRefusals: baseline?.mirroredRefusals ?? new Set<string>(),
    mirroredToolApprovals: baseline?.mirroredToolApprovals,
    observedRuntimeConfig: runtimeConfig
  }
  // Registrations can promote before the first mirror because untracked tables are additions.
  const nothingToWrite =
    updates.size === 0 &&
    (!hasCodexRegistrationEntries(runtimeConfig) ||
      // A known native source's unchanged tables need no write, so no path lookup either.
      (knownNative && !hasRegistrationsToPromote(runtimeConfig, systemConfig, baseline)))
  if (nothingToWrite && conflicts.size === 0 && runtimeValuesToPreserve.size === 0) {
    return { ...pending, ...nativeSource }
  }
  const { writeTarget, guest } = checkedSource ?? resolveHostSource()
  if (guest) {
    throw new CodexConfigLinkedIntoWslError(systemTomlPath)
  }
  // An unresolvable ~/.codex link could lead into a distro; stall rather than write through it.
  if (!('path' in writeTarget)) {
    throw writeTarget.error
  }
  const isPublished =
    nothingToWrite ||
    publishPromotedSettings({
      systemHomePath,
      targetPath: writeTarget.path,
      resolveHostSource,
      runtimeTomlPath,
      runtimeConfig,
      baseline,
      systemConfig,
      updates
    })
  return isPublished ? { ...pending, nativeSource: true } : null
}

/** The runtime's edits since the baseline; none without one. */
function collectRuntimeEdits(
  baseline: CodexSettingsBaseline | null,
  runtimeConfig: string,
  systemTomlPath: string
) {
  const updates = new Map<string, string>()
  const conflicts = new Map<string, CodexSettingsConflict>()
  const runtimeValuesToPreserve = new Map<string, string | null>()
  if (!baseline) {
    return { systemConfig: null, updates, conflicts, runtimeValuesToPreserve }
  }
  const system = observeAgentStateFile(systemTomlPath)
  if (system.kind === 'indeterminate') {
    throw system.error
  }
  const systemConfig = system.kind === 'present' ? system.value : null
  collectPromotionChanges({
    baseline,
    runtimeValues: readPromotedSettingValuesFromContent(runtimeConfig),
    systemValues: readPromotedSettingValuesFromContent(systemConfig ?? ''),
    updates,
    conflicts,
    runtimeValuesToPreserve
  })
  return { systemConfig, updates, conflicts, runtimeValuesToPreserve }
}

/** A missing or blank source config always needs the write that seeds it. */
function hasRegistrationsToPromote(
  runtimeConfig: string,
  systemConfig: string | null,
  baseline: CodexSettingsBaseline | null
): boolean {
  return (
    systemConfig === null ||
    systemConfig.trim() === '' ||
    planCodexRegistrationPromotion(
      runtimeConfig,
      systemConfig,
      baseline?.registrations ?? new Map()
    ).length > 0
  )
}

type PromotionPublication = {
  systemHomePath: string
  /** The file the source config resolved to. */
  targetPath: string
  resolveHostSource: () => HostSource
  runtimeTomlPath: string
  runtimeConfig: string
  baseline: CodexSettingsBaseline | null
  /** The source config this pass compared with the baseline. */
  systemConfig: string | null
  updates: Map<string, string>
}

/** Writes the runtime's edits into the source config. False when a file changed after Orca read it. */
function publishPromotedSettings(publication: PromotionPublication): boolean {
  const { systemHomePath, targetPath, runtimeConfig, baseline, updates } = publication
  // Defense in depth: false once ~/.codex retargeted or the runtime changed since this pass read it.
  const isCurrent = (): boolean => {
    const { writeTarget, guest } = publication.resolveHostSource()
    if (guest || !('path' in writeTarget) || writeTarget.path !== targetPath) {
      return false
    }
    const runtime = observeAgentStateFile(publication.runtimeTomlPath)
    return runtime.kind === 'present' && runtime.value === runtimeConfig
  }
  // A new home may later hold auth.json, so create it owner-only.
  mkdirSync(systemHomePath, { recursive: true, mode: 0o700 })
  // Dangling dotfile links may target a parent directory that does not exist yet.
  mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 })
  // Read the target before reconstructing it; registration promotion can run without a baseline.
  const target = observeAgentStateFile(targetPath)
  if (target.kind === 'indeterminate') {
    throw target.error
  }
  const computedFrom = target.kind === 'present' ? target.value : null
  if (baseline && computedFrom !== publication.systemConfig) {
    return false
  }
  // Seed missing or blank sources with all ordinary runtime settings so the next mirror retains them.
  const systemContent =
    computedFrom !== null && computedFrom.trim() !== ''
      ? computedFrom
      : extractOrdinaryCodexSettings(withoutToolApprovals(runtimeConfig))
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
  return (
    nextContent === systemContent ||
    writeTomlConfigAtomically(targetPath, nextContent, computedFrom, {
      // Promotion never rotated the user's config.toml.bak; keep it that way.
      backup: false,
      refuseWslTarget: true,
      isCurrent
    })
  )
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

function emptyPromotionPlan(): CodexSettingsPromotionPlan {
  return {
    conflicts: new Map(),
    runtimeValuesToPreserve: new Map(),
    mirroredMcpServers: new Set(),
    mirroredMcpServerRoot: false,
    mirroredRefusals: new Set()
  }
}
