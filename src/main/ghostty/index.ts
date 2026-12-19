import { platform } from 'node:os'
import type { WebContents } from 'electron'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { TerminalConfigImportPreview } from '../../shared/terminal/appearance/terminal-config-import-preview'
import type { Store } from '../persistence/loading-store/store'
import { translateMain } from '../i18n/main-i18n'
import {
  previewTerminalConfigImport,
  type TerminalConfigImporter,
  type TerminalConfigMapping
} from '../terminal-config-import/preview'
import { findGhosttyConfigPaths } from './discovery'
import { loadGhosttyConfig, type GhosttyConfig } from './config-loader'
import { mapGhosttyToOrca } from './mapper'
import { importGhosttyTheme } from './theme-mapping'

type ThemeReferencePatch = {
  diff: Partial<GlobalSettings>
  themeNames?: TerminalConfigImportPreview['terminalThemes']
  unsupportedKeys: string[]
}

// A slot whose theme the import selects gets exactly the config's explicit colors; other slots keep merging them.
async function themeReferencePatch(
  rawTheme: string | string[] | undefined,
  explicit: Partial<GlobalSettings>,
  pickedConfigDir: string | undefined,
  currentSettings: GlobalSettings,
  themeIncludeRoot?: string
): Promise<ThemeReferencePatch> {
  if (rawTheme === undefined) {
    return { diff: {}, unsupportedKeys: [] }
  }
  const { diff, themeNames, unsupportedKeys } = await importGhosttyTheme(
    Array.isArray(rawTheme) ? (rawTheme.at(-1) ?? '') : rawTheme,
    pickedConfigDir,
    currentSettings.terminalCustomThemes,
    themeIncludeRoot
  )
  if (themeNames.dark === undefined && themeNames.light === undefined) {
    return { diff: {}, unsupportedKeys }
  }
  const colors = explicit.terminalColorOverrides ?? {}
  // Explicit config keys (e.g. split-divider-color) override what the theme supplies, as in Ghostty.
  const themeDefaults = Object.fromEntries(
    Object.entries(diff).filter(([key]) => !Object.hasOwn(explicit, key))
  )
  return {
    diff: {
      ...themeDefaults,
      terminalColorOverrides:
        themeNames.dark !== undefined
          ? colors
          : { ...currentSettings.terminalColorOverrides, ...colors },
      ...(themeNames.light !== undefined ? { terminalColorOverridesLight: colors } : {})
    },
    themeNames,
    unsupportedKeys
  }
}

const GHOSTTY_IMPORTER: TerminalConfigImporter<GhosttyConfig> = {
  appName: 'Ghostty',
  pickerTitle: () => translateMain('native.dialog.importGhosttyConfig', 'Import Ghostty Config'),
  discover: findGhosttyConfigPaths,
  load: loadGhosttyConfig,
  map: async (
    { settings, includeWarnings, themeIncludeRoot },
    { currentSettings, pickedConfigDir }
  ): Promise<TerminalConfigMapping> => {
    const { theme: rawTheme, ...configKeys } = settings
    const mapped = mapGhosttyToOrca(configKeys, platform() === 'darwin')
    const theme = await themeReferencePatch(
      rawTheme,
      mapped.diff,
      pickedConfigDir,
      currentSettings,
      themeIncludeRoot
    )
    return {
      diff: { ...mapped.diff, ...theme.diff },
      unsupportedKeys: [...mapped.unsupportedKeys, ...theme.unsupportedKeys, ...includeWarnings],
      ...(theme.themeNames ? { terminalThemes: theme.themeNames } : {})
    }
  }
}

export function previewGhosttyImport(
  store: Store,
  source?: unknown,
  webContents?: WebContents
): Promise<TerminalConfigImportPreview> {
  return previewTerminalConfigImport(GHOSTTY_IMPORTER, store, source, webContents)
}
