import { translateMain } from '../i18n/main-i18n'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { BrowserWindow, dialog, type OpenDialogOptions, type WebContents } from 'electron'
import type { WarpThemeImportSkippedFile } from '../../shared/terminal-themes/terminal-custom-themes'
import { isYamlFile, MAX_THEME_FILES, type ThemeFileCandidate } from './theme-file-scanner'

export function createManualWarpThemeFileCandidates(filePaths: string[]): ThemeFileCandidate[] {
  const candidates = filePaths.map((filePath) => ({
    path: filePath,
    label: path.basename(filePath),
    contentHashDiscriminator: true
  }))
  if (candidates.length < 2) {
    return candidates
  }
  const compareLabels = new Intl.Collator(undefined, { sensitivity: 'base' }).compare
  return candidates.sort((left, right) => {
    const labelComparison = compareLabels(left.label, right.label)
    if (labelComparison !== 0) {
      return labelComparison
    }
    // Normalize click-ordered selections in main so duplicate basenames get deterministic IDs without persisting paths.
    return compareLabels(left.path, right.path)
  })
}

export function manualWarpThemeContentDiscriminator(label: string, content: string): string {
  return `${label}-${createHash('sha256').update(content).digest('hex').slice(0, 12)}`
}

export async function chooseManualWarpThemeFiles(webContents?: WebContents): Promise<
  | { canceled: true }
  | {
      canceled: false
      sourceLabel: string
      files: ThemeFileCandidate[]
      skippedFiles: WarpThemeImportSkippedFile[]
    }
> {
  const ownerWindow = webContents ? BrowserWindow.fromWebContents(webContents) : null
  const options: OpenDialogOptions = {
    title: translateMain('native.dialog.importWarpTheme', 'Import Warp Theme'),
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: translateMain('native.dialog.warpThemeYaml', 'Warp theme YAML'),
        extensions: ['yaml', 'yml']
      }
    ]
  }
  const result = ownerWindow
    ? await dialog.showOpenDialog(ownerWindow, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true }
  }
  const selectedYamlFiles = result.filePaths.filter(isYamlFile)
  const files = createManualWarpThemeFileCandidates(selectedYamlFiles).slice(0, MAX_THEME_FILES)
  const skippedFiles: WarpThemeImportSkippedFile[] =
    selectedYamlFiles.length > MAX_THEME_FILES
      ? [
          {
            label: translateMain(
              'settings.appearance.warpThemes.selectedSource',
              'Selected Warp themes'
            ),
            reason: translateMain(
              'settings.appearance.warpThemes.fileLimitHit',
              'Only the first {{max}} theme files were scanned.',
              { max: MAX_THEME_FILES }
            )
          }
        ]
      : []
  return {
    canceled: false,
    sourceLabel:
      files.length === 1
        ? (files[0]?.label ??
          translateMain('settings.appearance.warpThemes.singleTheme', 'Warp theme'))
        : translateMain('settings.appearance.warpThemes.selectedSource', 'Selected Warp themes'),
    files,
    skippedFiles
  }
}

export async function chooseManualWarpThemeFolderPath(
  webContents?: WebContents
): Promise<string | null> {
  const ownerWindow = webContents ? BrowserWindow.fromWebContents(webContents) : null
  const options: OpenDialogOptions = {
    title: translateMain('native.dialog.importWarpFolder', 'Import Warp Theme Folder'),
    properties: ['openDirectory']
  }
  const result = ownerWindow
    ? await dialog.showOpenDialog(ownerWindow, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) {
    return null
  }
  return result.filePaths[0]!
}
