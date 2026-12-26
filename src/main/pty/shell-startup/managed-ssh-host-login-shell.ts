import { existsSync } from 'node:fs'
import { win32 as pathWin32 } from 'node:path'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { readOpenSshDefaultShell } from '../../../shared/shell/launch/openssh-default-shell'
import {
  loadWindowsNativeRegistry,
  WINDOWS_REG_EXPAND_SZ,
  WINDOWS_REG_SZ
} from '../../windows/windows-native-registry'

const OPENSSH_REGISTRY_SUBKEY = 'SOFTWARE\\OpenSSH'
const DEFAULT_SHELL_VALUE = 'DefaultShell'

/** Reads OpenSSH DefaultShell in UTF-16 via the native registry addon; undefined falls back to reg.exe. */
function readNativeOpenSshDefaultShell(): string | undefined {
  try {
    const registry = loadWindowsNativeRegistry()
    const values = registry.getRegistryKey(registry.HK.LM, OPENSSH_REGISTRY_SUBKEY)
    if (values === null) {
      return ''
    }
    if (!values || typeof values !== 'object') {
      return undefined
    }
    const matchingEntry = Object.entries(values).find(
      ([name]) => name.toLowerCase() === DEFAULT_SHELL_VALUE.toLowerCase()
    )
    if (!matchingEntry) {
      return ''
    }
    const entry = matchingEntry[1]
    if (
      !entry ||
      (entry.type !== WINDOWS_REG_SZ && entry.type !== WINDOWS_REG_EXPAND_SZ) ||
      typeof entry.value !== 'string'
    ) {
      return undefined
    }
    return entry.value.trim()
  } catch {
    return undefined
  }
}

function readWindowsOpenSshDefaultShell(): string {
  return readOpenSshDefaultShell({ readNativeDefaultShell: readNativeOpenSshDefaultShell })
}

/** Match relay DefaultShell for SSH-managed Windows hosts only; desktop and user-started servers retain their defaults (#9327). */
export function resolveManagedSshHostLoginShell(
  env: NodeJS.ProcessEnv = process.env,
  existsPath: (path: string) => boolean = existsSync,
  readDefaultShell: () => string = readWindowsOpenSshDefaultShell
): string | undefined {
  if (process.platform !== 'win32' || !env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV]) {
    return undefined
  }
  const shell = readDefaultShell()
  // Agent planners quote for PowerShell; cmd/bash would receive the wrong command syntax.
  const name = pathWin32.basename(shell).toLowerCase()
  if (name !== 'pwsh.exe' && name !== 'powershell.exe') {
    return undefined
  }
  return existsPath(shell) ? shell : undefined
}
