import { realpath } from 'node:fs/promises'
import { homedir, platform } from 'node:os'
import path from 'node:path'
import { readConfigFile } from '../terminal-config-import/config-file-reader'
import type { LoadedTerminalConfig } from '../terminal-config-import/preview'
import { parseGhosttyConfig } from './parser'

const MAX_INCLUDE_FILES = 64
const MAX_INCLUDE_BYTES = 4_000_000

export type GhosttyConfig = {
  settings: Record<string, string | string[]>
  includeWarnings: string[]
}

type ConfigInclude = { filePath: string; optional: boolean }

function asArray(value: string | string[] | undefined): string[] {
  if (value === undefined) {
    return []
  }
  return Array.isArray(value) ? value : [value]
}

function mergeParsedConfig(
  target: Record<string, string | string[]>,
  parsed: Record<string, string | string[]>
): void {
  for (const [key, value] of Object.entries(parsed)) {
    // Ghostty appends repeatable keys across config files instead of replacing them.
    if (key === 'palette' || key === 'font-family') {
      target[key] = [...asArray(target[key]), ...asArray(value)]
      continue
    }
    target[key] = value
  }
}

function resolveConfigInclude(value: string, containingFile: string): ConfigInclude | null {
  const optional = value.startsWith('?')
  let filePath = optional ? value.slice(1) : value
  if (filePath.startsWith('"') && filePath.endsWith('"')) {
    filePath = filePath.slice(1, -1)
  }
  if (!filePath) {
    return null
  }
  if (platform() !== 'win32' && filePath.startsWith('~/')) {
    filePath = path.join(homedir(), filePath.slice(2))
  }
  return { filePath: path.resolve(path.dirname(containingFile), filePath), optional }
}

export async function loadGhosttyConfig(
  configPaths: string[]
): Promise<LoadedTerminalConfig<GhosttyConfig>> {
  const settings: GhosttyConfig['settings'] = {}
  const includeWarnings = new Set<string>()
  const readPaths: string[] = []
  const loadedPaths = new Set<string>()
  const includes: ConfigInclude[] = []
  let nextInclude = 0
  let includedBytes = 0
  let firstError: string | null = null

  function mergeConfigFile(filePath: string, canonicalPath: string, content: string): void {
    const { 'config-file': directives, ...parsed } = parseGhosttyConfig(content)
    mergeParsedConfig(settings, parsed)
    readPaths.push(filePath)
    for (const value of asArray(directives)) {
      if (value === '') {
        includes.length = nextInclude
        continue
      }
      const include = resolveConfigInclude(value, canonicalPath)
      if (include) {
        if (includes.length === MAX_INCLUDE_FILES) {
          includeWarnings.add('config-file (too many included files)')
          continue
        }
        includes.push(include)
      }
    }
  }

  // Ghostty reads all default configs before draining its queue of includes.
  for (const configPath of configPaths) {
    const canonicalPath = await realpath(configPath).catch(() => path.resolve(configPath))
    const read = await readConfigFile(canonicalPath)
    if (!read.ok) {
      firstError ??= read.error
      continue
    }
    loadedPaths.add(canonicalPath)
    mergeConfigFile(configPath, canonicalPath, read.content)
  }

  while (nextInclude < includes.length) {
    const { filePath, optional } = includes[nextInclude++]
    const canonicalPath = await realpath(filePath).catch(() => filePath)
    if (loadedPaths.has(canonicalPath)) {
      includeWarnings.add(`config-file (${path.basename(filePath)} already read)`)
      continue
    }
    const read = await readConfigFile(canonicalPath)
    if (!read.ok) {
      if (!(optional && read.missing)) {
        includeWarnings.add(`config-file (${path.basename(filePath)} could not be read)`)
      }
      continue
    }
    includedBytes += Buffer.byteLength(read.content)
    if (includedBytes > MAX_INCLUDE_BYTES) {
      includeWarnings.add('config-file (included files are too large)')
      break
    }
    loadedPaths.add(canonicalPath)
    mergeConfigFile(filePath, canonicalPath, read.content)
  }
  return { config: { settings, includeWarnings: [...includeWarnings] }, readPaths, firstError }
}
