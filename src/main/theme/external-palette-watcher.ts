import { watch, type FSWatcher } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  EXTERNAL_LIVE_THEME_ID,
  parseExternalPaletteToml
} from '../../shared/terminal-themes/external-palette-toml'
import {
  MAX_TERMINAL_CUSTOM_THEMES,
  normalizeTerminalCustomThemes,
  TERMINAL_COLOR_KEYS,
  type TerminalCustomTheme
} from '../../shared/terminal-themes/terminal-custom-themes'

const DEFAULT_DEBOUNCE_MS = 150

export type ExternalPaletteStore = {
  getSettings(): Pick<GlobalSettings, 'terminalCustomThemes'>
  updateSettings(
    updates: Pick<GlobalSettings, 'terminalCustomThemes'>,
    options?: { notifyListeners?: boolean }
  ): unknown
}

export type ExternalPaletteWatcherOptions = {
  home?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  debounceMs?: number
}

export type ExternalPaletteWatcherHandle = {
  dispose: () => void
}

type PaletteCandidate = {
  filePath: string
  sourceLabel: string
  watchDirs: string[]
}

function resolveXdgDir(envValue: string | undefined, fallback: string): string {
  const trimmed = envValue?.trim()
  return trimmed && isAbsolute(trimmed) ? trimmed : fallback
}

export function resolveExternalPaletteCandidates(
  home: string,
  env: NodeJS.ProcessEnv
): PaletteCandidate[] {
  const configHome = resolveXdgDir(env.XDG_CONFIG_HOME, join(home, '.config'))
  const stateHome = resolveXdgDir(env.XDG_STATE_HOME, join(home, '.local', 'state'))

  const genericFile = join(configHome, 'orca', 'theme.toml')
  const omarchyFile = join(stateHome, 'omarchy', 'current', 'theme', 'colors.toml')
  const omarchyThemeDir = dirname(omarchyFile)
  const omarchyCurrentDir = dirname(omarchyThemeDir)
  const omarchyStateDir = dirname(omarchyCurrentDir)

  return [
    {
      filePath: genericFile,
      sourceLabel: 'theme.toml',
      watchDirs: [dirname(genericFile)]
    },
    {
      filePath: omarchyFile,
      sourceLabel: 'Omarchy',
      watchDirs: [omarchyStateDir, omarchyCurrentDir, omarchyThemeDir]
    }
  ]
}

function isSameExternalTheme(
  existing: TerminalCustomTheme | undefined,
  next: TerminalCustomTheme
): boolean {
  if (
    !existing ||
    existing.id !== next.id ||
    existing.name !== next.name ||
    existing.source !== next.source ||
    existing.mode !== next.mode ||
    (existing.sourceLabel ?? undefined) !== (next.sourceLabel ?? undefined)
  ) {
    return false
  }
  return TERMINAL_COLOR_KEYS.every(
    (key) => (existing.terminal[key] ?? undefined) === (next.terminal[key] ?? undefined)
  )
}

export function mergeExternalLivePalette(
  currentRaw: GlobalSettings['terminalCustomThemes'],
  parsed: TerminalCustomTheme,
  importedAt: string = new Date().toISOString()
): TerminalCustomTheme[] | null {
  const currentThemes = normalizeTerminalCustomThemes(currentRaw)
  const existingIndex = currentThemes.findIndex((theme) => theme.id === EXTERNAL_LIVE_THEME_ID)
  if (isSameExternalTheme(currentThemes[existingIndex], parsed)) {
    return null
  }
  if (existingIndex === -1 && currentThemes.length >= MAX_TERMINAL_CUSTOM_THEMES) {
    return null
  }
  const nextEntry: TerminalCustomTheme = {
    ...parsed,
    importedAt
  }
  return existingIndex !== -1
    ? currentThemes.map((theme, index) => (index === existingIndex ? nextEntry : theme))
    : [...currentThemes, nextEntry]
}

function isMissingFileError(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export function startLinuxExternalPaletteWatcher(
  store: ExternalPaletteStore,
  options: ExternalPaletteWatcherOptions = {}
): ExternalPaletteWatcherHandle {
  const platform = options.platform ?? process.platform
  if (platform !== 'linux') {
    return { dispose: () => {} }
  }

  const home = options.home ?? homedir()
  const env = options.env ?? process.env
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS
  const candidates = resolveExternalPaletteCandidates(home, env)
  const watchDirs = [...new Set(candidates.flatMap((candidate) => candidate.watchDirs))]

  const watchers = new Map<string, { watcher: FSWatcher; ino: number }>()
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  let syncing = false
  let resyncRequested = false

  const closeWatcher = (dir: string): void => {
    const entry = watchers.get(dir)
    if (!entry) {
      return
    }
    watchers.delete(dir)
    try {
      entry.watcher.close()
    } catch {
      // Watcher already closed.
    }
  }

  const scheduleSync = (): void => {
    if (disposed) {
      return
    }
    if (debounceTimer) {
      clearTimeout(debounceTimer)
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      void runSync()
    }, debounceMs)
  }

  const findNearestExistingDir = async (
    targetDir: string
  ): Promise<{ dir: string; ino: number } | null> => {
    let cursor = targetDir
    while (!disposed) {
      try {
        const dirStat = await stat(cursor)
        if (dirStat.isDirectory()) {
          return { dir: cursor, ino: dirStat.ino }
        }
      } catch {
        // Walk up to the nearest existing ancestor for later discovery.
      }
      const parent = dirname(cursor)
      if (parent === cursor) {
        return null
      }
      cursor = parent
    }
    return null
  }

  const refreshWatchers = async (): Promise<void> => {
    const desired = new Map<string, number>()
    for (const dir of watchDirs) {
      if (disposed) {
        return
      }
      const target = await findNearestExistingDir(dir)
      if (target) {
        desired.set(target.dir, target.ino)
      }
    }
    if (disposed) {
      return
    }
    for (const dir of watchers.keys()) {
      if (!desired.has(dir)) {
        closeWatcher(dir)
      }
    }
    for (const [dir, ino] of desired) {
      if (disposed) {
        return
      }
      const existing = watchers.get(dir)
      // Re-attach when an atomic directory/symlink swap replaces the inode under a watched path.
      if (existing && existing.ino === ino) {
        continue
      }
      closeWatcher(dir)
      try {
        const watcher = watch(dir, { persistent: false }, () => scheduleSync())
        watcher.on('error', () => {
          closeWatcher(dir)
          scheduleSync()
        })
        watchers.set(dir, { watcher, ino })
      } catch {
        // Directory disappeared or is not watchable; skip without blocking startup.
      }
    }
  }

  const readActivePalette = async (): Promise<TerminalCustomTheme | null> => {
    for (const candidate of candidates) {
      let content: string
      try {
        content = await readFile(candidate.filePath, 'utf8')
      } catch (error) {
        if (isMissingFileError(error)) {
          continue
        }
        return null
      }
      // Keep last-good palette if the highest-priority existing file is mid-write or invalid.
      return parseExternalPaletteToml(content, { sourceLabel: candidate.sourceLabel })
    }
    return null
  }

  const runSync = async (): Promise<void> => {
    if (disposed) {
      return
    }
    if (syncing) {
      resyncRequested = true
      return
    }
    syncing = true
    try {
      await refreshWatchers()
      if (disposed) {
        return
      }
      const parsed = await readActivePalette()
      if (disposed || !parsed) {
        return
      }
      const nextThemes = mergeExternalLivePalette(store.getSettings().terminalCustomThemes, parsed)
      if (nextThemes) {
        store.updateSettings({ terminalCustomThemes: nextThemes }, { notifyListeners: true })
      }
    } finally {
      syncing = false
      if (resyncRequested && !disposed) {
        resyncRequested = false
        void runSync()
      }
    }
  }

  void runSync()

  return {
    dispose: () => {
      if (disposed) {
        return
      }
      disposed = true
      if (debounceTimer) {
        clearTimeout(debounceTimer)
        debounceTimer = null
      }
      for (const dir of watchers.keys()) {
        closeWatcher(dir)
      }
    }
  }
}
