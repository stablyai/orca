import { readFileSync } from 'node:fs'
import { isFileMissing } from '../../../errors/errno-code'
import {
  writeCanonicalOpenCodePluginAtomically,
  writeOverlayOpenCodePluginAtomically
} from './opencode-plugin-atomic-write'
import { dirname, join } from 'node:path'
import {
  InvalidOpenCodeTuiConfigError,
  registerOpenCodeTuiPlugin
} from './opencode-tui-config-registration'
import {
  isInstalledOpenCodePluginCurrent,
  isOverlayOpenCodePluginCurrent
} from './opencode-installed-plugin'

/** OpenCode 2 loads plugins-subdirectory TUI entrypoints; v1 requires explicit config registration. */
export function openCodeTuiPluginDirName(pluginFileName: string): string {
  return `${pluginFileName.replace(/\.js$/, '')}-tui`
}

/** OpenCode 1.x loads a server file only from `flat`, OpenCode 2 from both places. */
export function openCodeServerPluginPaths(pluginsDir: string, pluginFileName: string) {
  return {
    flat: join(pluginsDir, pluginFileName),
    nested: join(pluginsDir, openCodeTuiPluginDirName(pluginFileName), 'server.js')
  }
}

export function readOpenCodeFile(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (isFileMissing(error)) {
      return null
    }
    throw error
  }
}

export type ManagedPlugin = {
  read: (path: string) => string
  marker: string
  installed?: { serverPath: string; server: string; tui: string }
}

/**
 * Install the dual-context TUI copy before the server file, whose load-time check decides whether to stand down.
 * Returns false when OpenCode 1.x cannot load the copy.
 */
export function writeOpenCodeTuiPlugin(
  pluginsDir: string,
  pluginFileName: string,
  source: string,
  ownership: 'canonical' | 'overlay' = 'canonical',
  managed?: ManagedPlugin
): boolean {
  return writeOpenCodeTuiPluginDirectory(
    pluginsDir,
    openCodeTuiPluginDirName(pluginFileName),
    source,
    ownership,
    managed && { ...managed, pluginFileName }
  )
}

let cachedTuiSource: {
  source: string
  directoryName: string
  tuiSource: string
  tuiBytes: Buffer
  isDerived: boolean
} | null = null

export function resolveOpenCodeTuiSource(source: string, directoryName: string) {
  if (
    cachedTuiSource &&
    cachedTuiSource.source === source &&
    cachedTuiSource.directoryName === directoryName
  ) {
    return cachedTuiSource
  }
  // The 1.x TUI loader rejects a default object that also exposes server().
  const isDerived =
    source.includes('const ORCA_STATUS_AGENT = "opencode";') &&
    source.includes('async function setupLegacyOpenCodeTui(')
  const tuiSource = isDerived
    ? `${source.replace(/^export default /m, 'const orcaServerPlugin = ')}\nconst { server: _orcaServerOnly, ...orcaTuiPlugin } = orcaServerPlugin;\nexport default { id: ${JSON.stringify(directoryName.replace(/-tui$/, ''))}, setup: setupOpenCode2Status, ...orcaTuiPlugin, tui: setupLegacyOpenCodeTui };\n`
    : source
  cachedTuiSource = {
    source,
    directoryName,
    tuiSource,
    tuiBytes: Buffer.from(tuiSource, 'utf8'),
    isDerived
  }
  return cachedTuiSource
}

export function writeOpenCodeTuiPluginDirectory(
  pluginsDir: string,
  directoryName: string,
  source: string,
  ownership: 'canonical' | 'overlay' = 'canonical',
  managed?: ManagedPlugin & { pluginFileName: string }
): boolean {
  const dir = join(pluginsDir, directoryName)
  const entry = join(dir, 'tui.js')
  const { tuiSource, tuiBytes, isDerived } = resolveOpenCodeTuiSource(source, directoryName)
  const isCurrent =
    ownership === 'canonical' ? isInstalledOpenCodePluginCurrent : isOverlayOpenCodePluginCurrent
  const files = [[entry, tuiSource]]
  if (managed) {
    files.push([managed.installed?.serverPath ?? join(pluginsDir, managed.pluginFileName), source])
  }
  // Validate both destinations before changing either one.
  const changed = files.filter(([path, expected]) => {
    if (!managed) {
      return !isCurrent(entry, tuiBytes)
    }
    try {
      const current = managed.read(path)
      const installed = managed.installed
      if (installed && current !== (path === entry ? installed.tui : installed.server)) {
        throw Object.assign(new Error('OpenCode plugin changed during refresh'), {
          path,
          code: 'EEXIST'
        })
      }
      if (current === expected) {
        return false
      }
      if (!current.includes(managed.marker)) {
        throw Object.assign(new Error('Plugin already exists'), { path, code: 'EEXIST' })
      }
    } catch (error) {
      if (managed.installed || !isFileMissing(error)) {
        throw error
      }
    }
    return true
  })
  if (changed.some(([path]) => path === entry)) {
    const write =
      ownership === 'canonical'
        ? writeCanonicalOpenCodePluginAtomically
        : writeOverlayOpenCodePluginAtomically
    write(entry, tuiSource)
  }
  return !isDerived || !!managed?.installed || registerTuiPlugin(pluginsDir, entry, ownership)
}

function registerTuiPlugin(
  pluginsDir: string,
  entry: string,
  ownership: 'canonical' | 'overlay'
): boolean {
  try {
    registerOpenCodeTuiPlugin(dirname(pluginsDir), entry, ownership)
    return true
  } catch (error) {
    if (!(error instanceof InvalidOpenCodeTuiConfigError)) {
      throw error
    }
    // Invalid TUI settings must not block the separate server status plugin.
    console.warn('[OpenCode] Failed to register TUI status plugin:', entry, error)
    return false
  }
}
