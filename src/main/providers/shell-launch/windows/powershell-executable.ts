import { readdirSync, readlinkSync, statSync } from 'node:fs'
import { win32 as pathWin32 } from 'node:path'
import type { WindowsPowerShellImplementation } from './powershell'
import {
  getPwshInstallRoots,
  getPwshSearchEnvs,
  getWindowsPowerShellPath,
  isLaunchablePwshTarget,
  isPreviewPwshPath,
  isWindowsAppExecutionAliasPath,
  orderPwshCandidates,
  powerShellFamilyOf,
  prefersPwsh,
  readAppPathValues,
  readWindowsEnv,
  type PowerShellFamily,
  type WindowsPowerShellResolveOptions
} from './pwsh-install-candidates'

export type { WindowsPowerShellResolveOptions } from './pwsh-install-candidates'

/** Reject zero-byte alias stubs even if future Windows versions move them outside WindowsApps. */
function defaultIsRealExecutable(candidate: string): boolean {
  if (isWindowsAppExecutionAliasPath(candidate)) {
    return false
  }
  try {
    const info = statSync(candidate)
    return info.isFile() && info.size > 0
  } catch {
    return false
  }
}

function defaultResolveAppExecutionAlias(candidate: string): string | null {
  try {
    return pathWin32.resolve(pathWin32.dirname(candidate), readlinkSync(candidate))
  } catch {
    return null
  }
}

function defaultListDirectory(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function findPwsh(options: WindowsPowerShellResolveOptions): string | null {
  const isRealExecutable = options.isRealExecutable ?? defaultIsRealExecutable
  const resolveAlias = options.resolveAppExecutionAlias ?? defaultResolveAppExecutionAlias
  const envs = getPwshSearchEnvs(options)
  const candidates = orderPwshCandidates({
    envs,
    roots: getPwshInstallRoots(envs),
    listDirectory: options.listDirectory ?? defaultListDirectory,
    appPaths: (options.readAppPaths ?? readAppPathValues)()
  })
  let firstPreview: string | null = null
  for (const candidate of candidates) {
    const target = isWindowsAppExecutionAliasPath(candidate) ? resolveAlias(candidate) : candidate
    if (isLaunchablePwshTarget(candidate, target) && isRealExecutable(target)) {
      const found = pathWin32.normalize(target)
      // A flat Store alias can resolve to a preview package; previews wait for every stable candidate.
      if (!isPreviewPwshPath(found)) {
        return found
      }
      firstPreview ??= found
    }
  }
  return firstPreview
}

export function getWindowsCmdPath(env: NodeJS.ProcessEnv = process.env): string {
  const comspec = readWindowsEnv([env], ['ComSpec', 'COMSPEC'])
  if (comspec) {
    return comspec
  }
  const systemRoot = readWindowsEnv([env], ['SystemRoot', 'WINDIR', 'windir']) || 'C:\\Windows'
  return pathWin32.join(systemRoot, 'System32', 'cmd.exe')
}

/** Null when neither a real executable nor safe Store package target resolves; callers try the next shell. */
export function resolveWindowsPowerShellExecutablePath(
  family: PowerShellFamily,
  options: WindowsPowerShellResolveOptions = {}
): string | null {
  if ((options.platform ?? process.platform) !== 'win32') {
    return null
  }
  if (family === 'pwsh.exe') {
    return findPwsh(options)
  }
  const inbox = getWindowsPowerShellPath(options.env ?? process.env)
  return (options.isRealExecutable ?? defaultIsRealExecutable)(inbox) ? inbox : null
}

/**
 * The absolute executable a PowerShell-family shell request should launch: pwsh when the shell
 * or setting asks for it (or Auto) and an install exists, else inbox Windows PowerShell 5.1.
 * A real absolute path is kept for its own family. Null for other shells, off Windows, or when
 * nothing launchable exists. Checks files only; never starts pwsh.
 */
export function resolveWindowsPowerShellLaunch(
  shell: string | undefined,
  implementation: WindowsPowerShellImplementation | undefined,
  options: WindowsPowerShellResolveOptions = {}
): string | null {
  const family = powerShellFamilyOf(shell)
  if ((options.platform ?? process.platform) !== 'win32' || !family || !shell) {
    return null
  }
  const trimmed = shell.trim()
  const given =
    pathWin32.isAbsolute(trimmed) && (options.isRealExecutable ?? defaultIsRealExecutable)(trimmed)
      ? pathWin32.normalize(trimmed)
      : null
  if (family === 'pwsh.exe' && given) {
    return given
  }
  const pwsh = prefersPwsh(family, implementation)
    ? resolveWindowsPowerShellExecutablePath('pwsh.exe', options)
    : null
  return pwsh ?? given ?? resolveWindowsPowerShellExecutablePath('powershell.exe', options)
}

/** Requested shell (a real absolute path is kept first) → its family → inbox PowerShell → cmd.exe. */
export function resolveWindowsPowerShellSpawnChain(
  requestedShell: string,
  options: WindowsPowerShellResolveOptions = {}
): string[] {
  const env = options.env ?? process.env
  const chain: string[] = []
  const seen = new Set<string>()
  const add = (candidate: string | null): void => {
    if (!candidate) {
      return
    }
    const normalized = pathWin32.normalize(candidate)
    const key = normalized.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      chain.push(normalized)
    }
  }

  const family = powerShellFamilyOf(requestedShell)
  if (family) {
    // The shell's own family as implementation: a real absolute path stays, a name is searched.
    add(resolveWindowsPowerShellLaunch(requestedShell, family, options))
  }
  // Inbox PowerShell avoids Store alias launch hazards.
  add(resolveWindowsPowerShellExecutablePath('powershell.exe', options))
  // cmd.exe remains the last attempt when policy blocks both PowerShell variants.
  add(getWindowsCmdPath(env))
  return chain
}
