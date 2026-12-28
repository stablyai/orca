import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { runProcess } from '@orca/process-host'
import { createCancelledConnectAttemptError } from '../connection/reconnect/ssh-connect-attempt-cancellation'

const BINARY_PROBE_TIMEOUT_MS = 3_000
const SECURITY_KEY_PROVIDER_CACHE_MAX = 64

const securityKeySupportByProbeKey = new Map<string, Promise<boolean>>()

function systemSshPaths(platform: NodeJS.Platform): string[] {
  if (platform !== 'win32') {
    return ['/usr/bin/ssh', '/usr/local/bin/ssh', '/opt/homebrew/bin/ssh']
  }
  const systemRoot = process.env.SystemRoot || process.env.WINDIR
  return systemRoot ? [win32.join(systemRoot, 'System32', 'OpenSSH', 'ssh.exe')] : []
}

function findSshOnPath(platform: NodeJS.Platform): string | null {
  const pathValue = process.env.PATH
  if (!pathValue) {
    return null
  }
  const pathApi = platform === 'win32' ? win32 : posix
  const executable = platform === 'win32' ? 'ssh.exe' : 'ssh'
  for (const entry of pathValue.split(pathApi.delimiter)) {
    const directory = entry.trim().replace(/^"|"$/g, '')
    if (!directory) {
      continue
    }
    const candidate = pathApi.join(directory, executable)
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

async function isExecutableFile(candidate: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    if (!(await stat(candidate)).isFile()) {
      return false
    }
    if (platform !== 'win32') {
      await access(candidate, constants.X_OK)
    }
    return true
  } catch {
    return false
  }
}

async function fileExistsAsync(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK)
    return true
  } catch {
    return false
  }
}

async function listSystemSshCandidatesAsync(platform: NodeJS.Platform): Promise<string[]> {
  const seen = new Set<string>()
  const candidates: string[] = []
  const tryAdd = async (candidate: string): Promise<void> => {
    if (seen.has(candidate)) {
      return
    }
    seen.add(candidate)
    if (await isExecutableFile(candidate, platform)) {
      candidates.push(candidate)
    }
  }
  for (const candidate of systemSshPaths(platform)) {
    await tryAdd(candidate)
  }
  const pathValue = process.env.PATH
  if (pathValue) {
    const pathApi = platform === 'win32' ? win32 : posix
    const executable = platform === 'win32' ? 'ssh.exe' : 'ssh'
    for (const entry of pathValue.split(pathApi.delimiter)) {
      const directory = entry.trim().replace(/^"|"$/g, '')
      if (directory) {
        await tryAdd(pathApi.join(directory, executable))
      }
    }
  }
  return candidates
}

/** True when `ssh -G` resolves a usable FIDO2 provider (`internal` or an existing library path). */
export async function hasUsableSecurityKeyProvider(
  sshGOutput: string,
  envProvider = process.env.SSH_SK_PROVIDER,
  fileExists: (path: string) => Promise<boolean> | boolean = fileExistsAsync
): Promise<boolean> {
  for (const rawLine of sshGOutput.split(/\r?\n/)) {
    const match = /^securitykeyprovider\s+(.+)$/i.exec(rawLine.trim())
    if (!match?.[1]) {
      continue
    }
    const rawValue = match[1].trim()
    const normalized = rawValue.toLowerCase()
    if (normalized === 'internal') {
      return true
    }
    if (!rawValue || normalized === 'none') {
      return false
    }
    // OpenSSH leaves literal "$SSH_SK_PROVIDER" when built without internal libfido2 and the env var is unset.
    if (rawValue === '$SSH_SK_PROVIDER') {
      const configured = envProvider?.trim()
      return configured ? Boolean(await fileExists(configured)) : false
    }
    return Boolean(await fileExists(rawValue))
  }
  return false
}

function probeBinarySecurityKeyProvider(
  sshPath: string,
  host: string,
  signal?: AbortSignal
): Promise<boolean> {
  const envProvider = process.env.SSH_SK_PROVIDER ?? ''
  const cacheKey = `${sshPath}\0${host}\0${envProvider}`
  // A cancelled login must neither cancel a shared probe nor cache a false result.
  const cache = signal ? undefined : securityKeySupportByProbeKey
  const cached = cache?.get(cacheKey)
  if (cached) {
    return cached
  }
  if (cache && cache.size >= SECURITY_KEY_PROVIDER_CACHE_MAX) {
    cache.clear()
  }
  const pending = runProcess({
    program: sshPath,
    args: ['-G', '--', host],
    signal,
    timeoutMs: BINARY_PROBE_TIMEOUT_MS
  })
    .then(async (result) => {
      if (result.code !== 0) {
        cache?.delete(cacheKey)
        return false
      }
      return await hasUsableSecurityKeyProvider(result.stdout, envProvider)
    })
    .catch(() => {
      // Do not pin transient probe failures or timeouts for the lifetime of the process.
      cache?.delete(cacheKey)
      return false
    })
  cache?.set(cacheKey, pending)
  return pending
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

export async function findSystemSshAsync(): Promise<string | null> {
  if (process.env.ORCA_SYSTEM_SSH_PATH) {
    return process.env.ORCA_SYSTEM_SSH_PATH
  }
  return (await listSystemSshCandidatesAsync(process.platform))[0] ?? null
}

/** Prefer an OpenSSH binary with a usable FIDO2 provider (e.g. Homebrew on macOS when Apple's /usr/bin/ssh lacks internal libfido2). */
export async function findSystemSshForSecurityKey(options?: {
  host?: string
  signal?: AbortSignal
  candidates?: readonly string[]
  probe?: (sshPath: string) => Promise<boolean>
}): Promise<string | null> {
  if (!options?.candidates && process.env.ORCA_SYSTEM_SSH_PATH) {
    return process.env.ORCA_SYSTEM_SSH_PATH
  }
  const candidates = options?.candidates ?? (await listSystemSshCandidatesAsync(process.platform))
  const host = options?.host?.trim() || 'localhost'
  const selected = await firstCapableBinary(
    candidates,
    options?.probe ??
      ((candidate) => probeBinarySecurityKeyProvider(candidate, host, options?.signal)),
    options?.signal
  )
  return selected ?? candidates[0] ?? null
}

async function binarySupportsKeyType(
  sshPath: string,
  keyType: string,
  signal?: AbortSignal
): Promise<boolean> {
  try {
    const result = await runProcess({
      program: sshPath,
      args: ['-Q', 'key'],
      timeoutMs: BINARY_PROBE_TIMEOUT_MS,
      signal
    })
    return result.code === 0 && result.stdout.split(/\r?\n/).includes(keyType)
  } catch {
    return false
  }
}

/** Prefer an OpenSSH binary that can load this key type (Apple's /usr/bin/ssh lacks ML-DSA keys that Homebrew's supports). */
export async function findSystemSshForKeyType(
  keyType: string,
  signal?: AbortSignal,
  securityKeyHost?: string
): Promise<string | null> {
  if (process.env.ORCA_SYSTEM_SSH_PATH) {
    return process.env.ORCA_SYSTEM_SSH_PATH
  }
  const candidates = await listSystemSshCandidatesAsync(process.platform)
  const selected = await firstCapableBinary(
    candidates,
    (candidate) => binarySupportsKeyType(candidate, keyType, signal),
    signal
  )
  // No client supports the primary key. Keep an existing security-key fallback usable.
  if (!selected && securityKeyHost) {
    return findSystemSshForSecurityKey({ host: securityKeyHost, candidates, signal })
  }
  return selected ?? candidates[0] ?? null
}

async function firstCapableBinary(
  candidates: readonly string[],
  probe: (sshPath: string) => Promise<boolean>,
  signal?: AbortSignal
): Promise<string | null> {
  for (const candidate of candidates) {
    if (signal?.aborted) {
      throw createCancelledConnectAttemptError()
    }
    const capable = await probe(candidate)
    if (signal?.aborted) {
      throw createCancelledConnectAttemptError()
    }
    if (capable) {
      return candidate
    }
  }
  return null
}
