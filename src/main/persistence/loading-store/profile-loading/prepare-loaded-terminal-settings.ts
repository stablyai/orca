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
  migratedExternalVisibility.repos = migratedExternalVisibility.repos.map((loaded) => {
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
  })
  // Legacy Option-as-Alt true broke non-US characters; let the layout probe choose once.
  const rawOptionAsAlt = parsed.settings?.terminalMacOptionAsAlt
  const alreadyMigrated = parsed.settings?.terminalMacOptionAsAltMigrated === true
  const migratedOptionAsAlt: 'auto' | 'true' | 'false' | 'left' | 'right' = alreadyMigrated
    ? (rawOptionAsAlt ?? 'auto')
    : rawOptionAsAlt === undefined || rawOptionAsAlt === 'true'
      ? 'auto'
      : rawOptionAsAlt
  const floatingTerminalDefaultedForAllUsers =
    parsed.settings?.floatingTerminalDefaultedForAllUsers === true
  // Existing profiles flip the old persisted off default once and keep later opt-outs; new ones start off.
  const floatingTerminalCohortDefault = parsed.settings?.floatingWorkspaceInSettings !== false
  const migratedFloatingTerminalEnabled = floatingTerminalDefaultedForAllUsers
    ? (parsed.settings?.floatingTerminalEnabled ?? floatingTerminalCohortDefault)
    : floatingTerminalCohortDefault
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
  const floatingTerminalCwdMigrated =
    parsed.settings?.floatingTerminalCwdMigratedToAppWorkspace === true
  // Repair the old empty notes-directory migration; terminal cwd and notes now resolve separately.
  const configuredFloatingTerminalCwd = floatingTerminalCwdMigrated
    ? !parsed.settings?.floatingTerminalCwd
      ? defaults.settings.floatingTerminalCwd
      : parsed.settings.floatingTerminalCwd
    : parsed.settings?.floatingTerminalCwd === undefined
      ? defaults.settings.floatingTerminalCwd
      : parsed.settings.floatingTerminalCwd
  const normalizedFloatingTerminalTrustedCwds = normalizeFloatingWorkspaceTrustedCwds(
    parsed.settings?.floatingTerminalTrustedCwds,
    homeDir
  )
  const migratedFloatingTerminalTrustedCwds = [...normalizedFloatingTerminalTrustedCwds.trustedCwds]
  const rawLegacyFloatingTerminalCwd = parsed.settings?.floatingTerminalCwd
  const shouldTrustLegacyFloatingTerminalCwd =
    !floatingTerminalCwdMigrated &&
    typeof rawLegacyFloatingTerminalCwd === 'string' &&
    rawLegacyFloatingTerminalCwd.trim().length > 0 &&
    rawLegacyFloatingTerminalCwd.trim() !== '~'
  if (!floatingTerminalCwdMigrated) {
    markNeedsSave()
  }
  if (shouldTrustLegacyFloatingTerminalCwd && rawLegacyFloatingTerminalCwd) {
    const canonicalLegacyCwd = canonicalizePersistedFloatingWorkspaceDirectory(
      rawLegacyFloatingTerminalCwd,
      homeDir
    )
    if (canonicalLegacyCwd && !migratedFloatingTerminalTrustedCwds.includes(canonicalLegacyCwd)) {
      // An explicitly configured legacy floating cwd establishes prior trust.
      migratedFloatingTerminalTrustedCwds.push(canonicalLegacyCwd)
      normalizedFloatingTerminalTrustedCwds.changed = true
    }
  }
  if (normalizedFloatingTerminalTrustedCwds.changed) {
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
    migratedOptionAsAlt,
    migratedFloatingTerminalEnabled,
    migratedOsc52Clipboard,
    migratedTerminalColorOverrides,
    migratedFloatingTerminalCwd,
    migratedFloatingTerminalTrustedCwds,
    osc52ClipboardNoticePending
  }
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
