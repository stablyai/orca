import { realpath } from 'node:fs/promises'
import { homedir, platform } from 'node:os'
import path from 'node:path'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { isDescendantOrEqualExact } from '../filesystem/local-file-io/filesystem-path-containment'
import { readConfigFile } from '../terminal-config-import/config-file-reader'
import type { LoadedTerminalConfig } from '../terminal-config-import/preview'
import { GHOSTTY_IMPORT_SETTING_KEYS } from './mapper'
import { parseGhosttyConfig } from './parser'

const MAX_INCLUDE_FILES = 64
const MAX_INCLUDE_BYTES = 4_000_000
const INCLUDED_CONFIG_KEYS = new Set([...GHOSTTY_IMPORT_SETTING_KEYS, 'config-file', 'theme'])

export type GhosttyConfig = {
  settings: Record<string, string | string[]>
  includeWarnings: string[]
  themeIncludeRoot?: string
}

type ConfigInclude = { filePath: string; optional: boolean; root: string }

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

function resolveConfigInclude(
  value: string,
  containingFile: string,
  root: string
): ConfigInclude | null {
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
  return { filePath: path.resolve(path.dirname(containingFile), filePath), optional, root }
}

export async function loadGhosttyConfig(
  configPaths: string[]
): Promise<LoadedTerminalConfig<GhosttyConfig>> {
  const settings: GhosttyConfig['settings'] = Object.create(null)
  const includeWarnings = new Set<string>()
  const readPaths: string[] = []
  const loadedPaths = new Set<string>()
  const includes: ConfigInclude[] = []
  let nextInclude = 0
  let includedBytes = 0
  let firstError: string | null = null
  let themeIncludeRoot: string | undefined

  function mergeConfigFile(
    filePath: string,
    canonicalPath: string,
    content: string,
    includeRoot?: string
  ): void {
    const { 'config-file': directives, ...parsed } = parseGhosttyConfig(
      content,
      includeRoot ? INCLUDED_CONFIG_KEYS : undefined
    )
    if (parsed.theme !== undefined) {
      themeIncludeRoot = includeRoot
    }
    mergeParsedConfig(settings, parsed)
    readPaths.push(filePath)
    for (const value of asArray(directives)) {
      if (value === '') {
        includes.length = nextInclude
        continue
      }
      const include = resolveConfigInclude(
        value,
        canonicalPath,
        includeRoot ?? path.dirname(canonicalPath)
      )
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
    if (loadedPaths.has(canonicalPath)) {
      continue
    }
    const read = await readConfigFile(canonicalPath)
    if (!read.ok) {
      firstError ??= read.error
      continue
    }
    loadedPaths.add(canonicalPath)
    mergeConfigFile(configPath, canonicalPath, read.content)
  }

  while (nextInclude < includes.length) {
    const { filePath, optional, root } = includes[nextInclude++]
    if (root === path.parse(root).root || !isDescendantOrEqualExact(filePath, root)) {
      includeWarnings.add('config-file (outside the config folder)')
      continue
    }
    let canonicalPath: string
    try {
      canonicalPath = await realpath(filePath)
    } catch (error) {
      if (!(optional && isDefinitiveAbsence(error))) {
        includeWarnings.add('config-file (could not read an included file)')
      }
      continue
    }
    if (!isDescendantOrEqualExact(canonicalPath, root)) {
      includeWarnings.add('config-file (outside the config folder)')
      continue
    }
    if (loadedPaths.has(canonicalPath)) {
      includeWarnings.add('config-file (included file already read)')
      continue
    }
    const read = await readConfigFile(canonicalPath)
    if (!read.ok) {
      if (!(optional && read.missing)) {
        includeWarnings.add('config-file (could not read an included file)')
      }
      continue
    }
    includedBytes += Buffer.byteLength(read.content)
    if (includedBytes > MAX_INCLUDE_BYTES) {
      includeWarnings.add('config-file (included files are too large)')
      break
    }
    loadedPaths.add(canonicalPath)
    mergeConfigFile(filePath, canonicalPath, read.content, root)
  }
  return {
    config: { settings, includeWarnings: [...includeWarnings], themeIncludeRoot },
    readPaths,
    firstError
  }
}
