import { readFile, stat } from 'node:fs/promises'
import type { WebContents } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import { translateMain } from '../i18n/main-i18n'

import {
  type WarpThemeImportPreview,
  type WarpThemeImportSource,
  makeCustomTerminalThemeSelection,
  normalizeTerminalColorOverrides,
  normalizeTerminalCustomThemes,
  type TerminalCustomTheme
} from '#shared/terminal-themes/terminal-custom-themes'
import { parseWarpThemeYamlWithTimeout } from './parser-runner'
import { sanitizeReadError } from './theme-file-scanner'
import {
  createPreviewOperationBudget,
  pushPreviewBudgetSkippedFile,
  type PreviewOperationBudget,
  type WarpThemePreviewOptions
} from './preview-operation-budget'
import { validateImportSource } from '../configuration-import/import-source-validation'
import { filesFromAutoDirectories } from './auto-discovered-theme-files'
import { filesFromDirectory, type ThemeSourceSelection } from './theme-source-selection'
import {
  chooseManualWarpThemeFiles,
  chooseManualWarpThemeFolderPath,
  manualWarpThemeContentDiscriminator
} from './manual-warp-theme-files'

const MAX_THEME_FILE_BYTES = 1_000_000
const WARP_THEME_IMPORT_SOURCE_KINDS = ['auto', 'chooseFile', 'chooseFolder'] as const

type ThemeSourceResolution = {
  selection: ThemeSourceSelection
  budget: PreviewOperationBudget
}

async function resolveThemeSource(
  source: WarpThemeImportSource,
  webContents?: WebContents,
  options: WarpThemePreviewOptions = {}
): Promise<ThemeSourceResolution> {
  switch (source.kind) {
    case 'auto': {
      const budget = createPreviewOperationBudget(options)
      return { selection: await filesFromAutoDirectories(budget), budget }
    }
    case 'chooseFile': {
      const selection = await chooseManualWarpThemeFiles(webContents)
      return { selection, budget: createPreviewOperationBudget(options) }
    }
    case 'chooseFolder': {
      const folderPath = await chooseManualWarpThemeFolderPath(webContents)
      const budget = createPreviewOperationBudget(options)
      return {
        selection: folderPath
          ? await filesFromDirectory(folderPath, undefined, budget)
          : { canceled: true },
        budget
      }
    }
  }
}

// Why: ids keep only ASCII, so unrelated names can share one. A theme keeps the id of its place
// in the import, as before, unless that id is taken here or saved under another name.
function warpImportThemeId(
  theme: TerminalCustomTheme,
  occurrence: number,
  savedThemes: TerminalCustomTheme[],
  claimedIds: Set<string>
): string {
  const key = theme.name.normalize().toLowerCase()
  const matches = savedThemes.filter(
    ({ id, name, source }) =>
      source === 'warp' &&
      !claimedIds.has(id) &&
      (id === theme.id ||
        (id.startsWith(`${theme.id}-`) && /^\d{1,4}$/.test(id.slice(theme.id.length + 1)))) &&
      name.normalize().toLowerCase() === key
  )
  const placeId = occurrence > 1 ? `${theme.id}-${occurrence}` : theme.id
  if (!claimedIds.has(placeId)) {
    if (matches.some(({ id }) => id === placeId)) {
      return placeId
    }
    if (!savedThemes.some(({ id }) => id === placeId)) {
      // A saved copy with these colors is this theme under the id an earlier import gave it.
      // Saved colors are in the normalized key order, so normalize before comparing.
      const colors = JSON.stringify(normalizeTerminalColorOverrides(theme.terminal))
      return matches.find(({ terminal }) => JSON.stringify(terminal) === colors)?.id ?? placeId
    }
  }
  // Older imports could save two spellings of one name as separate themes.
  const existing = matches.find(({ name }) => name === theme.name) ?? matches[0]
  if (existing) {
    return existing.id
  }
  const used = new Set([...claimedIds, ...savedThemes.map((saved) => saved.id)])
  let id = theme.id
  for (let suffix = 2; used.has(id); suffix++) {
    id = `${theme.id}-${suffix}`
  }
  return id
}

export async function previewWarpThemeImport(
  store: Pick<Store, 'getSettings'>,
  source: unknown = { kind: 'auto' },
  webContents?: WebContents,
  options: WarpThemePreviewOptions = {}
): Promise<WarpThemeImportPreview> {
  const validatedSource = validateImportSource(source, WARP_THEME_IMPORT_SOURCE_KINDS)
  if (!validatedSource) {
    return {
      found: false,
      themes: [],
      skippedFiles: [],
      error: translateMain(
        'settings.appearance.warpThemes.invalidSource',
        'Invalid Warp theme import source.'
      )
    }
  }

  const { selection, budget } = await resolveThemeSource(validatedSource, webContents, options)
  if (selection.canceled) {
    return { found: false, canceled: true, themes: [], skippedFiles: [] }
  }

  const skippedFiles = [...selection.skippedFiles]
  const themes: WarpThemeImportPreview['themes'] = []
  const savedThemes = normalizeTerminalCustomThemes(store.getSettings().terminalCustomThemes)
  const claimedIds = new Set<string>()
  const idCounts = new Map<string, number>()
  const importedAt = new Date().toISOString()

  for (const [index, file] of selection.files.entries()) {
    if (budget.isExpired()) {
      pushPreviewBudgetSkippedFile(
        skippedFiles,
        selection.sourceLabel,
        budget.remainingThemeFiles(index, selection.files.length)
      )
      break
    }
    let content: string
    if (file.content !== undefined) {
      content = file.content
    } else {
      try {
        const info = await stat(file.path)
        if (!info.isFile()) {
          skippedFiles.push({
            label: file.label,
            reason: translateMain('settings.appearance.warpThemes.notAFile', 'Not a file.')
          })
          continue
        }
        if (info.size > MAX_THEME_FILE_BYTES) {
          skippedFiles.push({
            label: file.label,
            reason: translateMain(
              'settings.appearance.warpThemes.fileTooLarge',
              'File is too large to import ({{size}} bytes, limit {{limit}}).',
              { size: info.size, limit: MAX_THEME_FILE_BYTES }
            )
          })
          continue
        }
        content = await readFile(file.path, 'utf-8')
      } catch {
        skippedFiles.push({
          label: file.label,
          reason: sanitizeReadError(
            translateMain('settings.appearance.warpThemes.couldNotReadFile', 'Could not read file.')
          )
        })
        continue
      }
    }
    if (budget.isExpired()) {
      pushPreviewBudgetSkippedFile(
        skippedFiles,
        selection.sourceLabel,
        budget.remainingThemeFiles(index, selection.files.length)
      )
      break
    }

    const parsed = await parseWarpThemeYamlWithTimeout(
      content,
      file.label,
      {
        idDiscriminator:
          file.idDiscriminator ||
          (file.contentHashDiscriminator
            ? manualWarpThemeContentDiscriminator(file.label, content)
            : file.label || file.sourceLabel || selection.sourceLabel),
        importedAt,
        sourceLabel: file.sourceLabel ?? selection.sourceLabel
      },
      {
        timeoutMs: budget.remainingMs()
      }
    )
    if (!parsed.ok) {
      skippedFiles.push({ label: file.label, reason: parsed.reason })
      continue
    }

    const occurrence = (idCounts.get(parsed.theme.id) ?? 0) + 1
    idCounts.set(parsed.theme.id, occurrence)
    const id = warpImportThemeId(parsed.theme, occurrence, savedThemes, claimedIds)
    claimedIds.add(id)
    themes.push({ ...parsed.theme, id, selectionValue: makeCustomTerminalThemeSelection(id) })
  }

  // Renderer localizes empty results; reserve errors for actual discovery failures.
  return {
    found: themes.length > 0,
    sourceLabel: selection.sourceLabel,
    themes,
    skippedFiles
  }
}
