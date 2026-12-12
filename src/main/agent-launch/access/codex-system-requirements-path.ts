import { win32 } from 'node:path'
import { codexSystemConfigPath } from './codex-system-config-path'
import {
  loadWindowsNativeRegistry,
  WINDOWS_REG_EXPAND_SZ,
  WINDOWS_REG_SZ
} from '../../windows/windows-native-registry'

export async function codexSystemRequirementsPaths(): Promise<string[]> {
  if (process.platform !== 'win32') {
    return ['/etc/codex/requirements.toml']
  }
  const paths = [win32.join(win32.dirname(await codexSystemConfigPath()), 'requirements.toml')]
  if (process.arch === 'ia32') {
    throw new Error('The Codex requirements registry view could not be verified.')
  }
  const registry = loadWindowsNativeRegistry()
  const values = registry.getRegistryKey(registry.HK.LM, 'SOFTWARE\\Policies\\OpenAI\\Codex')
  if (values === null) {
    return paths
  }
  if (!values) {
    throw new Error('The Codex requirements registry key could not be read.')
  }
  for (const [name, entry] of Object.entries(values)) {
    if (name.toLowerCase() !== 'requirementspath') {
      continue
    }
    const path = entry?.value
    if (
      !entry ||
      (entry.type !== WINDOWS_REG_SZ && entry.type !== WINDOWS_REG_EXPAND_SZ) ||
      typeof path !== 'string' ||
      !win32.isAbsolute(path) ||
      /^[\\/]$/.test(win32.parse(path).root) ||
      /[\r\n\0]/.test(path) ||
      (entry.type === WINDOWS_REG_EXPAND_SZ && /%[^%]+%/.test(path))
    ) {
      throw new Error('The Codex requirements path could not be verified.')
    }
    // Older supported CLIs use the default path even when newer builds honor RequirementsPath.
    paths.push(path)
  }
  return [...new Set(paths)]
}
