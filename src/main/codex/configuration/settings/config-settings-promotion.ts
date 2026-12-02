import { mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { observeAgentStateFileAsync } from '../codex-path-observation'
import { resolvePromotionWriteTargetAsync } from './config-settings-promotion-write-target'
import { ConcurrentFileEditError } from '../../../filesystem/concurrent-file-edit-guard'
import { writeTextAtomicallyAsync } from '../../../filesystem/atomic-text-write-async'
import { resolvesIntoWslShareAsync } from '../../../wsl/filesystem/wsl-share-path-resolution'
import { resolveOrcaManagedCodexHomePath, getSystemCodexHomePath } from '../homes/codex-home-paths'
import { upsertPromotedSettingsInContent } from './codex-config-settings-upsert'
import {
  PROMOTED_STRUCTURED_KEYS,
  readPromotedSettingValuesFromContent
} from '../toml/config-toml-promoted-setting-values'
import { recoverGuardedFileAsync } from '../../../filesystem/guarded-file-publication-async'
import {
  getCodexSettingsBaselinePath,
  isGuestCarryForwardEmpty,
  observeCodexSettingsBaselineAsync,
  writeCodexSettingsBaseline,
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
import { migrateGuestCarryForward } from './codex-config-guest-carry-forward'
import { getLockedCodexTrustConfigPath } from '../../trust/toml/codex-trust-config-mutation-queue'
import { runExclusivelyForRuntimeAndSystemTrustConfig } from '../../trust/hooks/codex-hook-trust-queue'

export type CodexSettingsBaselineSnapshotOptions = {
  conflicts?: ReadonlyMap<string, CodexSettingsConflict>
  /** False for bootstrap baselines, which cannot establish canonical registration ownership. */
  mirroredRegistrations?: boolean
  /** Names copied from the canonical source in this mirror pass. */
  mirroredMcpServers?: ReadonlySet<string>
  mirroredMcpServerRoot?: boolean
  nativeSource?: boolean
  /** Source config whose native-source mark this pass trusted without resolving it. */
  confirmNativeSource?: string
  expectedRuntimeRaw?: string | null
}

/** Snapshot only after a successful mirror so pending runtime changes remain promotable. */
export async function snapshotCodexRuntimeSettingsBaseline(
  runtimeHomePath = resolveOrcaManagedCodexHomePath(),
  options: CodexSettingsBaselineSnapshotOptions = {}
): Promise<boolean> {
  try {
    const runtimeTomlPath = getLockedCodexTrustConfigPath(join(runtimeHomePath, 'config.toml'))
    // An empty baseline lets the first Codex write be detected and promoted.
    const observation = await observeAgentStateFileAsync(runtimeTomlPath)
    if (observation.kind === 'indeterminate') {
      throw observation.error
    }
    const runtimeConfig = observation.kind === 'present' ? observation.value : ''
    if (
      options.expectedRuntimeRaw !== undefined &&
      options.expectedRuntimeRaw !== (observation.kind === 'present' ? runtimeConfig : null)
    ) {
      return false
    }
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
    await writeCodexSettingsBaseline(runtimeHomePath, {
      settings,
      conflicts,
      registrations: options.mirroredRegistrations
        ? readCodexRegistrationBaseline(runtimeConfig)
        : new Map(),
      mcpServers: options.mirroredMcpServers ?? new Set(),
      mcpServerRoot: options.mirroredMcpServerRoot ?? false,
      nativeSource: options.nativeSource
    })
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
  /** A pass found ~/.codex outside any WSL distro; the baseline records it to skip that check later. */
  nativeSource?: boolean
  confirmNativeSource?: string
  /** The runtime snapshot the promotion plan used, including the absence of a new home. */
  runtimeRaw?: string | null
}

function getHostPromotionHomes(): CodexSettingsPromotionHomes {
  return {
    runtimeHomePath: resolveOrcaManagedCodexHomePath(),
    systemHomePath: getSystemCodexHomePath()
  }
}

/** Promote runtime edits before the mirror overwrites them; the WSL helper supplies distro homes. */
export async function promoteCodexRuntimeSettingsToSystem(
  homes?: CodexSettingsPromotionHomes
): Promise<CodexSettingsPromotionPlan | null> {
  const promotionHomes = homes ?? getHostPromotionHomes()
  try {
    const systemPath = join(promotionHomes.systemHomePath, 'config.toml')
    return await runExclusivelyForRuntimeAndSystemTrustConfig(
      promotionHomes.runtimeHomePath,
      async () => {
        for (let attempt = 0; attempt < PUBLISH_ATTEMPTS; attempt++) {
          const plan = await promoteCodexRuntimeSettingsToSystemUnsafe(promotionHomes)
          if (plan) {
            return plan
          }
        }
        throw new ConcurrentFileEditError(systemPath)
      },
      systemPath
    )
  } catch (error) {
    // Failed promotion must not block Codex launch.
    console.warn('[codex-settings-promotion] failed to promote runtime settings', error)
    return null
  }
}

const PUBLISH_ATTEMPTS = 3

/** Null when the user saved the source config after Orca read it; the caller redoes the pass. */
async function promoteCodexRuntimeSettingsToSystemUnsafe(
  homes: CodexSettingsPromotionHomes
): Promise<CodexSettingsPromotionPlan | null> {
  const { runtimeHomePath, systemHomePath } = homes
  const runtimeTomlPath = getLockedCodexTrustConfigPath(join(runtimeHomePath, 'config.toml'))
  const systemSpelling = join(systemHomePath, 'config.toml')
  const systemTomlPath = getLockedCodexTrustConfigPath(systemSpelling)
  if (resolve(runtimeTomlPath) === resolve(systemTomlPath)) {
    return emptyPromotionPlan()
  }
  let runtimeTomlObservation = await observeAgentStateFileAsync(runtimeTomlPath)
  if (runtimeTomlObservation.kind === 'absent') {
    await recoverGuardedFileAsync(runtimeTomlPath)
    runtimeTomlObservation = await observeAgentStateFileAsync(runtimeTomlPath)
  }
  if (runtimeTomlObservation.kind === 'indeterminate') {
    // Throw to stall the mirror rather than overwrite unreadable runtime changes.
    throw runtimeTomlObservation.error
  }
  const runtimeRaw = runtimeTomlObservation.kind === 'present' ? runtimeTomlObservation.value : null
  // Scalars need a baseline to distinguish stale copies from new Codex edits.
  let baselineObservation = await observeCodexSettingsBaselineAsync(runtimeHomePath)
  if (baselineObservation.kind === 'absent') {
    // Retiring the native mark swaps the baseline aside; a quit mid-swap must not read as no baseline.
    await recoverGuardedFileAsync(getCodexSettingsBaselinePath(runtimeHomePath))
    baselineObservation = await observeCodexSettingsBaselineAsync(runtimeHomePath)
  }
  const knownNative =
    baselineObservation.kind === 'present' &&
    baselineObservation.baseline.nativeSource === true &&
    !isCodexNativeSourceCheckPending(runtimeHomePath)
  // Without a trusted mark, check the pinned path before reading the source config.
  if (!knownNative && (await resolvesIntoWslShareAsync(systemTomlPath))) {
    throw new CodexConfigLinkedIntoWslError(systemTomlPath)
  }
  if (runtimeTomlObservation.kind === 'absent') {
    return {
      ...emptyPromotionPlan(),
      runtimeRaw,
      nativeSource: true,
      confirmNativeSource: knownNative ? systemSpelling : undefined
    }
  }
  if (baselineObservation.kind === 'indeterminate') {
    // An unreadable baseline cannot authorize mirroring over possible runtime edits.
    throw new Error('Codex settings baseline could not be read')
  }
  const baseline = baselineObservation.kind === 'present' ? baselineObservation.baseline : null
  if (baseline?.guestCarryForward && !isGuestCarryForwardEmpty(baseline.guestCarryForward)) {
    // Redo the pass on the files this just rewrote; the next one finds nothing left to carry.
    await migrateGuestCarryForward(
      runtimeHomePath,
      runtimeTomlObservation.value,
      baseline,
      baseline.guestCarryForward
    )
    return null
  }
  const mirroredMcpServers = baseline?.mcpServers ?? new Set<string>()
  const mirroredMcpServerRoot = baseline?.mcpServerRoot ?? false
  const updates = new Map<string, string>()
  const conflicts = new Map<string, CodexSettingsConflict>()
  const runtimeValuesToPreserve = new Map<string, string | null>()
  let systemConfig = ''
  if (baseline) {
    const systemObservation = await observeAgentStateFileAsync(systemTomlPath)
    if (systemObservation.kind === 'indeterminate') {
      throw systemObservation.error
    }
    systemConfig = systemObservation.kind === 'present' ? systemObservation.value : ''
    collectPromotionChanges({
      baseline,
      runtimeValues: readPromotedSettingValuesFromContent(runtimeTomlObservation.value),
      systemValues: readPromotedSettingValuesFromContent(systemConfig),
      updates,
      conflicts,
      runtimeValuesToPreserve
    })
  }
  // Registrations can promote before the first mirror because untracked tables are additions.
  const nothingToWrite =
    updates.size === 0 &&
    (!hasCodexRegistrationEntries(runtimeTomlObservation.value) ||
      // A known native source's unchanged tables need no write, so no path lookup either.
      (knownNative &&
        systemConfig.trim() !== '' &&
        planCodexRegistrationPromotion(
          runtimeTomlObservation.value,
          systemConfig,
          baseline?.registrations ?? new Map()
        ).length === 0))
  const clean = nothingToWrite && conflicts.size === 0 && runtimeValuesToPreserve.size === 0
  const pending = {
    conflicts,
    runtimeValuesToPreserve,
    mirroredMcpServers,
    mirroredMcpServerRoot,
    runtimeRaw
  }
  if (clean && knownNative) {
    return { ...pending, nativeSource: true, confirmNativeSource: systemSpelling }
  }
  if (knownNative && (await resolvesIntoWslShareAsync(systemTomlPath))) {
    throw new CodexConfigLinkedIntoWslError(systemTomlPath)
  }
  const plan = { ...pending, nativeSource: true }
  if (nothingToWrite) {
    return plan
  }
  // A new home may later hold auth.json, so create it owner-only.
  await mkdir(systemHomePath, { recursive: true, mode: 0o700 })
  // Dangling dotfile links may target a parent directory that does not exist yet.
  await mkdir(dirname(systemTomlPath), { recursive: true, mode: 0o700 })
  // Read the target before reconstructing it; registration promotion can run without a baseline.
  const writeTargetObservation = await observeAgentStateFileAsync(systemTomlPath)
  if (writeTargetObservation.kind === 'indeterminate') {
    throw writeTargetObservation.error
  }
  const targetExists = writeTargetObservation.kind === 'present'
  // Seed missing or blank sources with all ordinary runtime settings so the next mirror retains them.
  const systemContent =
    writeTargetObservation.kind === 'present' && writeTargetObservation.value.trim() !== ''
      ? writeTargetObservation.value
      : extractOrdinaryCodexSettings(runtimeTomlObservation.value)
  const withPromotedSettings = upsertPromotedSettingsInContent(systemContent, updates)
  // Plan against the seeded content to avoid appending registration tables already copied from runtime.
  const nextContent = applyCodexRegistrationPromotions(
    withPromotedSettings,
    planCodexRegistrationPromotion(
      runtimeTomlObservation.value,
      withPromotedSettings,
      baseline?.registrations ?? new Map()
    )
  )
  if (nextContent === systemContent) {
    return plan
  }
  const computedFrom = targetExists ? writeTargetObservation.value : null
  // Promotion never rotated the user's config.toml.bak; keep it that way.
  // Defense in depth: never publish over \\wsl$, even if ~/.codex became a link into a distro
  // after the check above; the retry then finds the link and pauses the sync.
  try {
    await writeTextAtomicallyAsync(systemTomlPath, nextContent, {
      backup: false,
      expectedRaw: computedFrom,
      beforePublish: async (path) => {
        const current = await resolvePromotionWriteTargetAsync(systemSpelling)
        if (current.path !== systemTomlPath || (await resolvesIntoWslShareAsync(path))) {
          throw new ConcurrentFileEditError(systemTomlPath)
        }
      }
    })
  } catch (error) {
    if (error instanceof ConcurrentFileEditError) {
      return null
    }
    throw error
  }
  return plan
}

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
    mirroredMcpServerRoot: false
  }
}
