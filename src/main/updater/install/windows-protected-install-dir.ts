import { win32 } from 'node:path'

const WINDOWS_PROTECTED_ENV_KEYS = new Set(['programfiles', 'programfiles(x86)', 'programw6432'])

function normalizeWindowsPath(value: string): string {
  const trimmed = value.trim()
  return !trimmed || /^[a-z]:$/i.test(trimmed)
    ? trimmed.toLowerCase()
    : win32.normalize(trimmed).replace(/\\+$/, '').toLowerCase()
}

function protectedWindowsInstallRoots(env: NodeJS.ProcessEnv): string[] {
  const roots = new Set(['c:\\program files', 'c:\\program files (x86)'])
  for (const [key, raw] of Object.entries(env)) {
    const value = raw?.trim()
    const lower = key.toLowerCase()
    if (value && lower === 'systemdrive') {
      const drive = value.replace(/\\+$/, '')
      roots.add(normalizeWindowsPath(`${drive}\\Program Files`))
      roots.add(normalizeWindowsPath(`${drive}\\Program Files (x86)`))
    } else if (value && WINDOWS_PROTECTED_ENV_KEYS.has(lower)) {
      roots.add(normalizeWindowsPath(value))
    }
  }
  return [...roots]
}

/** Synchronous, zero-I/O check: per-machine Program Files installs need UAC elevation, so unattended restarts must skip them. */
export function isWindowsProtectedInstallDirectory(
  execPath: string,
  env: NodeJS.ProcessEnv = process.env,
  installDirectory?: string
): boolean {
  const roots = protectedWindowsInstallRoots(env)
  const dirs = [win32.dirname(execPath), ...(installDirectory ? [installDirectory] : [])]
    .map(normalizeWindowsPath)
    .filter(Boolean)
  return dirs.some((dir) => roots.some((root) => dir === root || dir.startsWith(`${root}\\`)))
}
