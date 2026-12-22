import type { CodexSettingsBaselineSnapshotOptions } from './config-settings-promotion'
import { basename } from 'node:path'
import { digestFileContent } from '../../../filesystem/file-content-observation'
import { isDeepStrictEqual } from 'node:util'
import { codexHomeStateKey } from '../homes/codex-home-state'
import {
  PROMOTED_STRUCTURED_KEYS,
  readPromotedSettingValuesFromContent
} from '../toml/config-toml-promoted-setting-values'
import { readCodexRegistrationBaseline } from './config-plugin-registration-promotion'
import {
  isGuestCarryForwardEmpty,
  readStoredRegistrations,
  type CodexSettingsBaseline,
  type CodexSettingsConflict
} from './config-settings-baseline'

export type CodexSettingsPromotionPlan = {
  resourceSourceHomeKey?: string
  resourceReconciliationPending?: boolean
  previousSource?: CodexSettingsBaseline
  expectedBaseline?: string
  publishedConfig?: string
  conflicts: ReadonlyMap<string, CodexSettingsConflict>
  runtimeValuesToPreserve: ReadonlyMap<string, string | null>
  /** MCP names the previous mirror copied from the canonical source. */
  mirroredMcpServers: ReadonlySet<string>
  mirroredMcpServerRoot: boolean
  /** A pass found ~/.codex outside any WSL distro; the baseline records it to skip that check later. */
  nativeSource?: boolean
  systemHomePath?: string
  confirmNativeSource?: string
  /** Raw runtime config observed when this promotion plan was computed (null when absent). */
  observedRuntimeConfig?: string | null
}

export function previousResourceSource(baseline: CodexSettingsBaseline | null): string | undefined {
  return baseline ? (baseline.resourceSourceHomeKey ?? baseline.sourceHomeKey ?? '') : undefined
}

export function snapshotSettings(
  runtimeConfig: string,
  source: string,
  options: CodexSettingsBaselineSnapshotOptions
): CodexSettingsBaseline {
  const conflicts = options.conflicts ?? new Map<string, CodexSettingsConflict>()
  return {
    settings: baselineSettings(runtimeConfig, conflicts),
    conflicts,
    registrations: options.mirroredRegistrations
      ? readCodexRegistrationBaseline(runtimeConfig)
      : new Map(),
    mcpServers: options.mirroredMcpServers ?? new Set(),
    mcpServerRoot: options.mirroredMcpServerRoot ?? false,
    sourceHomeKey: codexHomeStateKey(source),
    resourceSourceHomeKey: options.resourceSourceHomeKey,
    resourceReconciliationPending: options.resourceReconciliationPending,
    nativeSource: options.nativeSource
  }
}

export function resourceReconciliationSnapshots(
  baseline: CodexSettingsBaseline,
  reconcile: boolean
): CodexSettingsBaseline[] {
  return reconcile
    ? [
        {
          ...baseline,
          resourceReconciliationPending:
            baseline.resourceReconciliationPending ||
            (baseline.resourceSourceHomeKey !== undefined &&
              baseline.resourceSourceHomeKey !== baseline.sourceHomeKey)
        },
        {
          ...baseline,
          resourceSourceHomeKey: baseline.sourceHomeKey ?? '',
          resourceReconciliationPending: false
        }
      ]
    : [baseline]
}

function baselineSettings(
  runtimeConfig: string,
  conflicts: ReadonlyMap<string, CodexSettingsConflict>
) {
  const runtimeValues = readPromotedSettingValuesFromContent(runtimeConfig)
  const settings = new Map<string, string | null>()
  for (const key of PROMOTED_STRUCTURED_KEYS) {
    const value = runtimeValues.get(key)
    if (!conflicts.has(key) && !value?.multiline) {
      // Null distinguishes known absence from keys added by a later schema.
      settings.set(key, value?.raw ?? null)
    }
  }
  return settings
}

export function sourceChangeJournal(
  plan: CodexSettingsPromotionPlan,
  before: string | null,
  after: string,
  systemHomePath: string,
  ownership: { names: ReadonlySet<string>; ownsRoot: boolean },
  write: (baseline: CodexSettingsBaseline, expected?: string) => string,
  read: () => CodexSettingsBaseline | null
) {
  const previous = plan.previousSource
  if (!previous) {
    return undefined
  }
  return (path: string, markAborted: () => void) => {
    const staged = stageSourceChange(path, previous, before, after, systemHomePath, ownership)
    const pending = staged.pendingSourceChange
    if (!pending) {
      throw new Error('Missing Codex source change journal')
    }
    let published: string | undefined
    return {
      commit() {
        published = write(staged, previous.observed)
        plan.expectedBaseline = published
        plan.publishedConfig = after
      },
      published() {
        published = write(
          { ...staged, pendingSourceChange: { ...pending, published: true } },
          published
        )
        plan.expectedBaseline = published
      },
      rollback() {
        // A cleanup error may have interrupted commit after the journal was published.
        if (!published) {
          const current = read()
          if (!current?.observed) {
            throw new Error('Could not verify the Codex settings journal')
          }
          if (current.pendingSourceChange?.stagedFile !== basename(path)) {
            return
          }
          published = current.observed
        }
        try {
          write(previous, published)
        } catch (error) {
          markAborted()
          throw error
        }
      }
    }
  }
}

// Record both sides before replacing config.toml so either interrupted state can be identified.
function stageSourceChange(
  temporaryPath: string,
  previous: CodexSettingsBaseline,
  before: string | null,
  after: string,
  systemHomePath: string,
  ownership: { names: ReadonlySet<string>; ownsRoot: boolean }
): CodexSettingsBaseline {
  return {
    ...previous,
    pendingSourceChange: {
      stagedFile: basename(temporaryPath),
      settings: Object.fromEntries(baselineSettings(after, new Map())),
      registrations: Object.fromEntries(
        [...readCodexRegistrationBaseline(after)].map(([name, fields]) => [
          name,
          Object.fromEntries(fields)
        ])
      ),
      before: before === null ? null : digestFileContent(before),
      after: digestFileContent(after),
      sourceHomeKey: codexHomeStateKey(systemHomePath),
      mcpServers: [...ownership.names],
      mcpServerRoot: ownership.ownsRoot
    }
  }
}

export function recoverSourceChange(
  baseline: CodexSettingsBaseline,
  config: string | null,
  stagedFileExists: (file: string) => boolean
): CodexSettingsBaseline {
  const pending = baseline.pendingSourceChange
  if (!pending) {
    return baseline
  }
  const hash = config === null ? null : digestFileContent(config)
  if (pending.stagedFile && pending.settings && pending.registrations) {
    if (!/^config\.toml\.\d+\.[a-f0-9-]+\.tmp$/.test(pending.stagedFile)) {
      throw new Error('Invalid Codex settings handoff file')
    }
    if (!pending.published && stagedFileExists(`${pending.stagedFile}.aborted`)) {
      return { ...baseline, pendingSourceChange: undefined }
    }
    if (!pending.published && hash !== pending.after) {
      if (hash === pending.before) {
        return { ...baseline, pendingSourceChange: undefined }
      }
      throw new Error('Codex config publication could not be verified after an interrupted switch.')
    }
    return {
      observed: baseline.observed,
      settings: new Map(Object.entries(pending.settings)),
      conflicts: new Map(),
      registrations: readStoredRegistrations(pending.registrations),
      tracksRegistrations: true,
      sourceHomeKey: pending.sourceHomeKey,
      resourceSourceHomeKey: previousResourceSource(baseline),
      resourceReconciliationPending: baseline.resourceReconciliationPending,
      mcpServers: new Set(pending.mcpServers),
      mcpServerRoot: pending.mcpServerRoot
    }
  }
  if (hash === pending.before) {
    return { ...baseline, pendingSourceChange: undefined }
  }
  if (config === null || hash !== pending.after) {
    throw new Error('Codex config changed during an interrupted CODEX_HOME switch.')
  }
  const conflicts = new Map<string, CodexSettingsConflict>()
  return {
    observed: baseline.observed,
    settings: baselineSettings(config, conflicts),
    conflicts,
    registrations: readCodexRegistrationBaseline(config),
    tracksRegistrations: true,
    sourceHomeKey: pending.sourceHomeKey,
    resourceSourceHomeKey: previousResourceSource(baseline),
    resourceReconciliationPending: baseline.resourceReconciliationPending,
    mcpServers: new Set(pending.mcpServers),
    mcpServerRoot: pending.mcpServerRoot
  }
}

export function emptyPromotionPlan(): CodexSettingsPromotionPlan {
  return {
    conflicts: new Map(),
    runtimeValuesToPreserve: new Map(),
    mirroredMcpServers: new Set(),
    mirroredMcpServerRoot: false
  }
}

// Only a clean mirror can switch sources. A pending edit must survive until its home returns.
export function planCodexSourceChange(
  baseline: CodexSettingsBaseline,
  runtimeConfig: string
): CodexSettingsPromotionPlan {
  const settings = readPromotedSettingValuesFromContent(runtimeConfig)
  if (
    baseline.conflicts.size ||
    (baseline.guestCarryForward && !isGuestCarryForwardEmpty(baseline.guestCarryForward)) ||
    [...settings].some(
      ([key, value]) => !value.multiline && value.raw !== baseline.settings.get(key)
    ) ||
    !isDeepStrictEqual(readCodexRegistrationBaseline(runtimeConfig), baseline.registrations)
  ) {
    throw new Error(
      'Codex settings sync paused until pending edits can sync to the previous CODEX_HOME.'
    )
  }
  return {
    ...emptyPromotionPlan(),
    previousSource: baseline,
    resourceSourceHomeKey: previousResourceSource(baseline),
    resourceReconciliationPending: baseline.resourceReconciliationPending,
    expectedBaseline: baseline.observed,
    observedRuntimeConfig: runtimeConfig,
    mirroredMcpServers: baseline.mcpServers,
    mirroredMcpServerRoot: baseline.mcpServerRoot
  }
}

export type CodexConfigMirrorResult =
  | { status: 'skipped-missing-source' }
  | { status: 'superseded' }
  | { status: 'refused-indeterminate'; error: unknown }
  | {
      status: 'mirrored'
      preservedConflictKeys: ReadonlySet<string>
      mirroredMcpServerNames: ReadonlySet<string>
      mirroredMcpServerRoot: boolean
    }

export function mirrorSnapshotOptions(
  plan: CodexSettingsPromotionPlan,
  result: Extract<CodexConfigMirrorResult, { status: 'mirrored' | 'skipped-missing-source' }>
): CodexSettingsBaselineSnapshotOptions {
  return result.status === 'skipped-missing-source'
    ? plan
    : {
        ...plan,
        conflicts: new Map(
          [...plan.conflicts].filter(([key]) => result.preservedConflictKeys.has(key))
        ),
        // Missing marketplace/plugin tables in later source configs now count as removals.
        mirroredRegistrations: true,
        mirroredMcpServers: result.mirroredMcpServerNames,
        mirroredMcpServerRoot: result.mirroredMcpServerRoot
      }
}
