import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'

function systemSshPaths(platform: NodeJS.Platform): string[] {
  if (platform !== 'win32') {
    return ['/usr/bin/ssh', '/usr/local/bin/ssh', '/opt/homebrew/bin/ssh']
  }
  const systemRoot = process.env.SystemRoot || process.env.WINDIR
  return systemRoot ? [win32.join(systemRoot, 'System32', 'OpenSSH', 'ssh.exe')] : []
}

function sshPathsOnPath(platform: NodeJS.Platform): string[] {
  const pathValue = process.env.PATH
  if (!pathValue) {
    return []
  }
  const pathApi = platform === 'win32' ? win32 : posix
  const executable = platform === 'win32' ? 'ssh.exe' : 'ssh'
  return pathValue
    .split(pathApi.delimiter)
    .map((entry) => entry.trim().replace(/^"|"$/g, ''))
    .filter(Boolean)
    .map((directory) => pathApi.join(directory, executable))
}

function findSshOnPath(platform: NodeJS.Platform): string | null {
  for (const candidate of sshPathsOnPath(platform)) {
    try {
      if (!statSync(candidate).isFile()) {
        continue
      }
      if (platform !== 'win32') {
        accessSync(candidate, constants.X_OK)
      }
      return candidate
    } catch {
      continue
    }
  }
  return null
}

export function findSystemSsh(): string | null {
  if (process.env.ORCA_SYSTEM_SSH_PATH) {
    return process.env.ORCA_SYSTEM_SSH_PATH
  }
  for (const candidate of systemSshPaths(process.platform)) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return findSshOnPath(process.platform)
}

/** Connection-time identity discovery must not synchronously probe PATH on the main thread. */
export async function findSystemSshAsync(): Promise<string | null> {
  if (process.env.ORCA_SYSTEM_SSH_PATH) {
    return process.env.ORCA_SYSTEM_SSH_PATH
  }
  for (const candidate of systemSshPaths(process.platform)) {
    try {
      await access(candidate)
      return candidate
    } catch {
      continue
    }
  }
  for (const candidate of sshPathsOnPath(process.platform)) {
    try {
      if (!(await stat(candidate)).isFile()) {
        continue
      }
      if (process.platform !== 'win32') {
        await access(candidate, constants.X_OK)
      }
      return candidate
    } catch {
      continue
    }
  }
  return null
}
