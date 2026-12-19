import type { Dirent } from 'node:fs'
import path from 'node:path'
import type { WarpThemeImportSkippedFile } from '../../shared/terminal-themes/terminal-custom-themes'
import { sortDirectoryEntriesByName } from './directory-entry-order'
import { openDirectory } from '../../shared/open-directory'
import { translateMain } from '../i18n/main-i18n'

export const MAX_THEME_FILES = 200
const MAX_THEME_DIRECTORY_DEPTH = 3
const MAX_THEME_DIRECTORIES = 80
const MAX_THEME_ENTRIES_PER_DIRECTORY = 500
const YAML_EXTENSIONS = new Set(['.yaml', '.yml'])
const REPOSITORY_METADATA = new Set(['.git', '.github', '.trunk'])

export type ThemeFileCandidate = {
  path: string
  label: string
  content?: string
  contentHashDiscriminator?: boolean
  idDiscriminator?: string
  sourceLabel?: string
}

export type WarpThemeScanBudget = {
  isExpired: () => boolean
}

export type WarpThemeDirectoryScanOptions = {
  themeFileLimit?: number
  reportThemeFileLimit?: boolean
}

type DirectoryScanBudget = {
  directoriesVisited: number
  directoryLimitReported: boolean
  entryLimitReported: boolean
  themeFileLimitHit: boolean
  previewBudgetReported: boolean
  themeFileLimit: number
}

type DirectoryScanState = {
  rootReadable: boolean
}

export function isYamlFile(filePath: string): boolean {
  return YAML_EXTENSIONS.has(path.extname(filePath).toLowerCase())
}

function isYamlFileEntry(entry: Dirent<string>): boolean {
  return (entry.isFile() || entry.isSymbolicLink()) && isYamlFile(entry.name)
}

function couldContainThemeFile(entry: Dirent<string>): boolean {
  return isYamlFileEntry(entry) || entry.isDirectory()
}

function reportPreviewBudgetExpired(
  sourceLabel: string,
  skippedFiles: WarpThemeImportSkippedFile[],
  budget: DirectoryScanBudget
): void {
  if (budget.previewBudgetReported) {
    return
  }
  skippedFiles.push({
    label: sourceLabel,
    reason: translateMain(
      'settings.appearance.warpThemes.previewBudgetScanExpired',
      'Preview budget expired before all theme files were scanned.'
    )
  })
  budget.previewBudgetReported = true
}

export function sanitizeReadError(fallback: string): string {
  // Preview results cross IPC; keep filesystem paths in main.
  return fallback
}

async function collectYamlFilesFromDirectory(
  directoryPath: string,
  sourceLabel: string,
  relativeDirectory: string,
  depth: number,
  files: ThemeFileCandidate[],
  skippedFiles: WarpThemeImportSkippedFile[],
  budget: DirectoryScanBudget,
  state: DirectoryScanState,
  scanBudget?: WarpThemeScanBudget
): Promise<void> {
  if (scanBudget?.isExpired()) {
    reportPreviewBudgetExpired(sourceLabel, skippedFiles, budget)
    return
  }
  if (files.length >= budget.themeFileLimit) {
    return
  }
  if (budget.directoriesVisited >= MAX_THEME_DIRECTORIES) {
    if (!budget.directoryLimitReported) {
      skippedFiles.push({
        label: sourceLabel,
        reason: translateMain(
          'settings.appearance.warpThemes.folderLimitHit',
          'Only the first {{max}} folders were scanned.',
          { max: MAX_THEME_DIRECTORIES }
        )
      })
      budget.directoryLimitReported = true
    }
    return
  }
  budget.directoriesVisited += 1

  const entries: Dirent<string>[] = []
  let entryLimitHit = false
  let previewBudgetExpiredWhileReading = false
  try {
    const directory = await openDirectory(directoryPath, { encoding: 'utf8' })
    if (depth === 0) {
      state.rootReadable = true
    }
    for await (const entry of directory) {
      if (scanBudget?.isExpired()) {
        previewBudgetExpiredWhileReading = true
        reportPreviewBudgetExpired(sourceLabel, skippedFiles, budget)
        break
      }
      if (entries.length >= MAX_THEME_ENTRIES_PER_DIRECTORY) {
        entryLimitHit = true
        break
      }
      entries.push(entry)
    }
  } catch {
    skippedFiles.push({
      label: relativeDirectory || sourceLabel,
      reason: sanitizeReadError(
        translateMain('settings.appearance.warpThemes.couldNotReadFolder', 'Could not read folder.')
      )
    })
    return
  }

  if (previewBudgetExpiredWhileReading) {
    return
  }
  // Warp's themes checkout includes tooling and workflow YAML that would consume theme slots.
  const inWarpDirectory = path.basename(directoryPath) === '.warp'
  const sortedEntries = sortDirectoryEntriesByName(
    entries.filter(
      (entry) =>
        !entry.isDirectory() ||
        (!REPOSITORY_METADATA.has(entry.name) && !(inWarpDirectory && entry.name === 'workflows'))
    )
  )
  if (entryLimitHit && !budget.entryLimitReported) {
    skippedFiles.push({
      label: relativeDirectory || sourceLabel,
      reason: translateMain(
        'settings.appearance.warpThemes.folderEntryLimitHit',
        'Only the first {{max}} folder entries were scanned.',
        { max: MAX_THEME_ENTRIES_PER_DIRECTORY }
      )
    })
    budget.entryLimitReported = true
  }

  for (const [index, entry] of sortedEntries.entries()) {
    if (scanBudget?.isExpired()) {
      if (sortedEntries.slice(index).some(couldContainThemeFile)) {
        reportPreviewBudgetExpired(sourceLabel, skippedFiles, budget)
      }
      return
    }
    if (files.length >= budget.themeFileLimit) {
      if (sortedEntries.slice(index).some(couldContainThemeFile)) {
        budget.themeFileLimitHit = true
      }
      return
    }
    const relativeLabel = relativeDirectory ? path.join(relativeDirectory, entry.name) : entry.name
    const entryPath = path.join(directoryPath, entry.name)
    if (isYamlFileEntry(entry)) {
      files.push({ path: entryPath, label: relativeLabel })
      continue
    }
    if (entry.isDirectory()) {
      if (depth >= MAX_THEME_DIRECTORY_DEPTH) {
        skippedFiles.push({
          label: relativeLabel,
          reason: translateMain(
            'settings.appearance.warpThemes.depthLimitReached',
            'Nested folder depth limit reached.'
          )
        })
        continue
      }
      await collectYamlFilesFromDirectory(
        entryPath,
        sourceLabel,
        relativeLabel,
        depth + 1,
        files,
        skippedFiles,
        budget,
        state,
        scanBudget
      )
      if (
        files.length >= budget.themeFileLimit &&
        sortedEntries.slice(index + 1).some(couldContainThemeFile)
      ) {
        budget.themeFileLimitHit = true
        return
      }
    }
  }
}

export async function scanWarpThemeDirectory(
  directoryPath: string,
  scanBudget?: WarpThemeScanBudget,
  options: WarpThemeDirectoryScanOptions = {}
): Promise<{
  sourceLabel: string
  rootReadable: boolean
  files: ThemeFileCandidate[]
  skippedFiles: WarpThemeImportSkippedFile[]
  themeFileLimitHit: boolean
}> {
  const sourceLabel =
    path.basename(directoryPath) ||
    translateMain('settings.appearance.warpThemes.themesLabel', 'Warp themes')
  const themeFileLimit = options.themeFileLimit ?? MAX_THEME_FILES
  const files: ThemeFileCandidate[] = []
  const skippedFiles: WarpThemeImportSkippedFile[] = []
  const budget: DirectoryScanBudget = {
    directoriesVisited: 0,
    directoryLimitReported: false,
    entryLimitReported: false,
    themeFileLimitHit: false,
    previewBudgetReported: false,
    themeFileLimit
  }
  const state: DirectoryScanState = { rootReadable: false }
  await collectYamlFilesFromDirectory(
    directoryPath,
    sourceLabel,
    '',
    0,
    files,
    skippedFiles,
    budget,
    state,
    scanBudget
  )
  if (budget.themeFileLimitHit && options.reportThemeFileLimit !== false) {
    skippedFiles.push({
      label: sourceLabel,
      reason: translateMain(
        'settings.appearance.warpThemes.fileLimitHit',
        'Only the first {{max}} theme files were scanned.',
        { max: themeFileLimit }
      )
    })
  }
  return {
    sourceLabel,
    rootReadable: state.rootReadable,
    files,
    skippedFiles,
    themeFileLimitHit: budget.themeFileLimitHit
  }
}
