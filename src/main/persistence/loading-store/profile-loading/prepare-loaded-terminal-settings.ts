import { migrateActionPermissionArgs } from '#shared/source-control/ai/recipes/source-control-action-permission-lift'
import { homedir } from 'node:os'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { WorktreeVisibilityDefaults, Repo } from '#shared/repository/repo-types'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { migrateExternalWorktreeVisibilityDefaults } from '#shared/worktree/visibility/external-worktree-visibility'
import { mergeLegacyCommitMessageAiIntoSourceControlAi } from '#shared/source-control/ai/settings/source-control-ai-legacy-reconciliation'
import { projectSourceControlAiToLegacyCommitMessageAi } from '#shared/source-control/ai/settings/source-control-ai-legacy-projection'
import {
  getDefaultCommitMessageAiSettings,
  normalizeSourceControlAiSettings,
  sourceControlAiSettingsFromLegacy
} from '#shared/source-control/ai/settings/source-control-ai-settings'
import {
  normalizeOsc52ClipboardDefaultOn,
  osc52ClipboardDefaultOnOverridesPersistedOff
} from '#shared/terminal/clipboard/osc52-clipboard-settings'
import { splitLegacyTerminalColorOverrides } from '#shared/terminal-themes/terminal-color-overrides'
import { migrateWindowsTerminalFontWeight } from '#shared/terminal/appearance/terminal-font-weight-windows-regular'
import {
  migrateTerminalScrollbackRows,
  migrateTerminalTuiScrollSensitivityDefault
} from '../../applying-settings/terminal-settings-migrations'
import { expandWorktreeBasePathHome } from '../../tracking-repos/repo-sanitization'
import {
  canonicalizePersistedFloatingWorkspaceDirectory,
  canonicalTrustedFloatingTerminalCwd,
  normalizeFloatingWorkspaceTrustedCwds
} from '../../restoring-sessions/floating-workspace-normalization'
import {
  isActualPlainObject,
  restoreOpaqueSourceControlAiAdditions,
  salvageLoadedCommitMessageAi,
  salvageLoadedSourceControlAi,
  stripOpaqueActionMapAdditions
} from '#shared/settings/desktop-settings-value-checks'
import type { CommitMessageAiSettings } from '#shared/source-control/ai/generation/commit-message-ai-types'
import type { SourceControlAiSettings } from '#shared/source-control/ai/settings/source-control-ai-settings-types'

export type PreparedLoadedTerminalSettings = {
  defaults: PersistedState
  migratedExternalVisibility: {
    repos: Repo[]
    defaults: WorktreeVisibilityDefaults
    changed: boolean
  }
  migratedTerminalScrollback: { rows: number; needsSave: boolean }
  migratedTerminalFontWeight: ReturnType<typeof migrateWindowsTerminalFontWeight>
  migratedTerminalTuiScrollSensitivity: {
    settings: Pick<
      GlobalSettings,
      'terminalTuiScrollSensitivity' | 'terminalTuiScrollSensitivityDefaultedToOne'
    >
    needsSave: boolean
  }
  migratedSourceControlAi: NonNullable<GlobalSettings['sourceControlAi']>
  salvagedLegacyCommitMessageAi: Partial<CommitMessageAiSettings> | undefined
  migratedOptionAsAlt: GlobalSettings['terminalMacOptionAsAlt']
  migratedFloatingTerminalEnabled: GlobalSettings['floatingTerminalEnabled']
  migratedOsc52Clipboard: Pick<
    GlobalSettings,
    'terminalAllowOsc52Clipboard' | 'terminalAllowOsc52ClipboardDefaultedOnForAllUsers'
  >
  migratedTerminalColorOverrides: ReturnType<typeof splitLegacyTerminalColorOverrides>
  migratedFloatingTerminalCwd: GlobalSettings['floatingTerminalCwd']
  migratedFloatingTerminalTrustedCwds: GlobalSettings['floatingTerminalTrustedCwds']
  osc52ClipboardNoticePending: boolean
}

export function prepareLoadedTerminalSettings(
  parsed: PersistedState,
  markNeedsSave: () => void
): PreparedLoadedTerminalSettings {
  const homeDir = homedir()
  const defaults = getDefaultPersistedState(homeDir)
  const migratedExternalVisibility = migrateExternalWorktreeVisibilityDefaults(
    Array.isArray(parsed.repos) ? parsed.repos : [],
    parsed.settings?.worktreeVisibilityDefaults
  )
  if (migratedExternalVisibility.changed) {
    markNeedsSave()
  }
  const migratedTerminalScrollback = migrateTerminalScrollbackRows(parsed.settings)
  if (migratedTerminalScrollback.needsSave) {
    markNeedsSave()
  }
  if (
    parsed.settings &&
    typeof parsed.settings === 'object' &&
    Object.hasOwn(parsed.settings, 'enableGitHubAttribution')
  ) {
    markNeedsSave()
  }
  const migratedTerminalFontWeight = migrateWindowsTerminalFontWeight(
    parsed.settings,
    process.platform
  )
  if (Object.keys(migratedTerminalFontWeight).length > 0) {
    markNeedsSave()
  }
  const migratedTerminalTuiScrollSensitivity = migrateTerminalTuiScrollSensitivityDefault(
    parsed.settings
  )
  if (migratedTerminalTuiScrollSensitivity.needsSave) {
    markNeedsSave()
  }
  const { sourceControlAi: migratedSourceControlAi, legacyCommitMessageAi } =
    resolveLoadedSourceControlAi(parsed.settings, defaults, markNeedsSave)
  migratedExternalVisibility.repos = migratedExternalVisibility.repos.map((repo) =>
    migrateLoadedRepo(repo, markNeedsSave)
  )
  // Legacy off values conflate default and opt-out; migrate only unstamped profiles.
  const migratedOsc52Clipboard = normalizeOsc52ClipboardDefaultOn(parsed.settings)
  const osc52ClipboardNoticePending =
    osc52ClipboardDefaultOnOverridesPersistedOff(parsed.settings) ||
    parsed.ui?.osc52ClipboardDefaultOnNoticePending === true
  if (parsed.settings?.terminalAllowOsc52ClipboardDefaultedOnForAllUsers !== true) {
    markNeedsSave()
  }
  const migratedTerminalColorOverrides = splitLegacyTerminalColorOverrides(parsed.settings)
  if (parsed.settings?.terminalColorOverridesSplit !== true) {
    markNeedsSave()
  }
  const configuredFloatingTerminalCwd = configuredFloatingCwd(
    parsed.settings,
    defaults.settings.floatingTerminalCwd
  )
  const trusted = normalizeFloatingWorkspaceTrustedCwds(
    parsed.settings?.floatingTerminalTrustedCwds,
    homeDir
  )
  const migratedFloatingTerminalTrustedCwds = [...trusted.trustedCwds]
  if (parsed.settings?.floatingTerminalCwdMigratedToAppWorkspace !== true) {
    markNeedsSave()
  }
  // An explicitly configured legacy floating cwd establishes prior trust.
  const legacyCwd = legacyFloatingCwd(parsed.settings)
  const legacyRoot =
    legacyCwd && canonicalizePersistedFloatingWorkspaceDirectory(legacyCwd, homeDir)
  const trustsLegacyRoot = legacyRoot && !trusted.trustedCwds.includes(legacyRoot)
  if (trustsLegacyRoot) {
    migratedFloatingTerminalTrustedCwds.push(legacyRoot)
  }
  if (trusted.changed || trustsLegacyRoot) {
    markNeedsSave()
  }
  // Why: settings are raw JSON here; a malformed cwd falls back to the default instead of failing reads.
  const migratedFloatingTerminalCwd =
    typeof configuredFloatingTerminalCwd === 'string'
      ? canonicalTrustedFloatingTerminalCwd(
          configuredFloatingTerminalCwd,
          migratedFloatingTerminalTrustedCwds,
          homeDir
        )
      : defaults.settings.floatingTerminalCwd
  if (migratedFloatingTerminalCwd !== configuredFloatingTerminalCwd) {
    markNeedsSave()
  }
  return {
    defaults,
    migratedExternalVisibility,
    migratedTerminalScrollback,
    migratedTerminalFontWeight,
    migratedTerminalTuiScrollSensitivity,
    migratedSourceControlAi,
    salvagedLegacyCommitMessageAi: legacyCommitMessageAi,
    migratedOptionAsAlt: migrateOptionAsAlt(parsed.settings),
    migratedFloatingTerminalEnabled: migrateFloatingTerminalEnabled(parsed.settings),
    migratedOsc52Clipboard,
    migratedTerminalColorOverrides,
    migratedFloatingTerminalCwd,
    migratedFloatingTerminalTrustedCwds,
    osc52ClipboardNoticePending
  }
}

function migrateLoadedRepo(loaded: Repo, markNeedsSave: () => void): Repo {
  const worktreeBasePath = expandWorktreeBasePathHome(loaded)
  const repo =
    worktreeBasePath === loaded.worktreeBasePath ? loaded : { ...loaded, worktreeBasePath }
  if (repo !== loaded) {
    markNeedsSave()
  }
  const actionOverrides = migrateActionPermissionArgs(repo.sourceControlAi?.actionOverrides)
  if (actionOverrides === repo.sourceControlAi?.actionOverrides) {
    return repo
  }
  markNeedsSave()
  return { ...repo, sourceControlAi: { ...repo.sourceControlAi, actionOverrides } }
}

/** Legacy Option-as-Alt true broke non-US characters; let the layout probe choose once. */
function migrateOptionAsAlt(
  settings: GlobalSettings | undefined
): GlobalSettings['terminalMacOptionAsAlt'] {
  const stored = settings?.terminalMacOptionAsAlt
  if (settings?.terminalMacOptionAsAltMigrated === true) {
    return stored ?? 'auto'
  }
  return stored === undefined || stored === 'true' ? 'auto' : stored
}

/** Existing profiles flip the old persisted off default once and keep later opt-outs; new ones start off. */
function migrateFloatingTerminalEnabled(settings: GlobalSettings | undefined): boolean {
  const cohortDefault = settings?.floatingWorkspaceInSettings !== false
  return settings?.floatingTerminalDefaultedForAllUsers === true
    ? (settings.floatingTerminalEnabled ?? cohortDefault)
    : cohortDefault
}

/** Repair the old empty notes-directory migration; terminal cwd and notes now resolve separately. */
function configuredFloatingCwd(settings: GlobalSettings | undefined, defaultCwd: string): unknown {
  const stored: unknown = settings?.floatingTerminalCwd
  const isUnset =
    settings?.floatingTerminalCwdMigratedToAppWorkspace === true ? !stored : stored === undefined
  return isUnset ? defaultCwd : stored
}

/** The folder a profile from before the migration had chosen; null for none or the home folder. */
function legacyFloatingCwd(settings: GlobalSettings | undefined): string | null {
  const stored: unknown = settings?.floatingTerminalCwd
  return settings?.floatingTerminalCwdMigratedToAppWorkspace !== true &&
    typeof stored === 'string' &&
    !['', '~'].includes(stored.trim())
    ? stored
    : null
}

function resolveLoadedSourceControlAi(
  settings: GlobalSettings | undefined,
  defaults: PersistedState,
  markNeedsSave: () => void
): {
  sourceControlAi: NonNullable<GlobalSettings['sourceControlAi']>
  legacyCommitMessageAi: Partial<CommitMessageAiSettings> | undefined
} {
  const salvagedSource = salvageLoadedSourceControlAi(settings?.sourceControlAi)
  const salvagedLegacy = salvageLoadedCommitMessageAi(settings?.commitMessageAi)
  const missingSource = salvagedSource.value === undefined
  if (
    missingSource ||
    salvagedSource.value.actions === undefined ||
    salvagedSource.repaired ||
    salvagedLegacy.repaired
  ) {
    markNeedsSave()
  }
  const sourceBeforeNormalization = missingSource
    ? sourceControlAiSettingsFromLegacy({
        ...(defaults.settings.commitMessageAi ?? getDefaultCommitMessageAiSettings()),
        ...salvagedLegacy.value
      })
    : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: known members were salvaged per field and defaults fill missing fields in normalizeSourceControlAiSettings.
      (salvagedSource.value as SourceControlAiSettings)
  const sourceActions = stripOpaqueActionMapAdditions({
    ...(isActualPlainObject(sourceBeforeNormalization.launchActionDefaults)
      ? sourceBeforeNormalization.launchActionDefaults
      : {}),
    ...(isActualPlainObject(sourceBeforeNormalization.actions)
      ? sourceBeforeNormalization.actions
      : {})
  })
  const actions = migrateActionPermissionArgs(sourceActions)
  if (actions !== sourceActions) {
    markNeedsSave()
  }
  const sourceWithActions = { ...sourceBeforeNormalization, actions }
  const legacyForMerge: CommitMessageAiSettings | undefined = !salvagedLegacy.value
    ? undefined
    : salvagedLegacy.repaired
      ? {
          ...projectSourceControlAiToLegacyCommitMessageAi(
            normalizeSourceControlAiSettings(sourceWithActions)
          ),
          ...salvagedLegacy.value
        }
      : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: intact legacy commitMessageAi passed member salvage.
        (salvagedLegacy.value as CommitMessageAiSettings)
  const merged = missingSource
    ? sourceWithActions
    : mergeLegacyCommitMessageAiIntoSourceControlAi(sourceWithActions, legacyForMerge)
  return {
    sourceControlAi: restoreOpaqueSourceControlAiAdditions(merged, salvagedSource.value),
    legacyCommitMessageAi: salvagedLegacy.value
  }
}
