/**
 * OS-level Agent Secret Shield: hides native CLI credential directories, SSH/GPG keys, and Orca's
 * own sealed vaults from agent shells so even a prompt-injected agent cannot read credential files
 * or inspect sibling processes' `/proc/<pid>/environ`.
 *
 * - Linux: Bubblewrap (`bwrap`) with `--unshare-pid --proc /proc` and `--tmpfs` overlays.
 * - macOS: Seatbelt (`sandbox-exec`) denying `file-read*` on sensitive credential subpaths.
 * - Windows: honestly reports `unavailable` (no fake protection).
 */
import { spawnProcess } from '@orca/process-host'
import { stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { CLI_VAULT_PROVIDER_SPECS } from '../cli-vault/cli-vault-providers'

export type AgentSecretSandboxBackend = 'bubblewrap' | 'seatbelt' | 'none'

export type AgentSecretSandboxStatus = {
  available: boolean
  backend: AgentSecretSandboxBackend
  platform: NodeJS.Platform
  pidIsolation: boolean
  hiddenPaths: string[]
  detail: string
  /** Whether Orca automatically wraps launched agent processes inside this OS sandbox. */
  enabled?: boolean
}

export type SandboxHiddenEntry = {
  path: string
  isFile: boolean
}

export type SandboxHiddenTarget = string | SandboxHiddenEntry

export type SandboxCommandSpec = {
  program: string
  args: string[]
  backend: AgentSecretSandboxBackend
  hiddenPaths: string[]
}

const EXTRA_SENSITIVE_HOME_SUBPATHS = ['.ssh', '.gnupg', '.netrc', '.npmrc']

/** Returns deduplicated existing credential entries with file vs directory metadata. */
export async function collectSensitiveCredentialEntries(
  options: {
    homeDir?: string
    orcaVaultDirs?: readonly string[]
    onlyExisting?: boolean
  } = {}
): Promise<SandboxHiddenEntry[]> {
  const homeDir = options.homeDir ?? os.homedir()
  const raw = new Set<string>()
  for (const spec of Object.values(CLI_VAULT_PROVIDER_SPECS)) {
    for (const sub of spec.homeCredentialSubpaths) {
      raw.add(path.join(homeDir, ...sub.split('/')))
    }
  }
  for (const sub of EXTRA_SENSITIVE_HOME_SUBPATHS) {
    raw.add(path.join(homeDir, ...sub.split('/')))
  }
  for (const vaultDir of options.orcaVaultDirs ?? []) {
    if (vaultDir) {
      raw.add(path.resolve(vaultDir))
    }
  }
  const list = [...raw].sort()
  if (options.onlyExisting === false) {
    return list.map((p) => ({
      path: p,
      isFile: p.endsWith('.netrc') || p.endsWith('.npmrc')
    }))
  }
  const checks = await Promise.all(
    list.map(async (p): Promise<SandboxHiddenEntry | null> => {
      try {
        const st = await stat(p)
        if (!st.isFile() && !st.isDirectory()) {
          return null
        }
        return { path: p, isFile: st.isFile() }
      } catch {
        return null
      }
    })
  )
  return checks.filter((entry): entry is SandboxHiddenEntry => entry !== null)
}

/** Returns deduplicated absolute paths that should be concealed from sandboxed agent shells. */
export async function collectSensitiveCredentialPaths(
  options: {
    homeDir?: string
    orcaVaultDirs?: readonly string[]
    onlyExisting?: boolean
  } = {}
): Promise<string[]> {
  const entries = await collectSensitiveCredentialEntries(options)
  return entries.map((e) => e.path)
}

/** Pure argv builder for Linux Bubblewrap (tested directly without spawning bwrap). */
export function buildBubblewrapSandboxCommand(
  command: readonly string[],
  hiddenPaths: readonly SandboxHiddenTarget[],
  bwrapBinary = 'bwrap'
): SandboxCommandSpec {
  const args: string[] = [
    '--dev-bind',
    '/',
    '/',
    '--unshare-pid',
    '--proc',
    '/proc',
    '--die-with-parent'
  ]
  const paths: string[] = []
  for (const item of hiddenPaths) {
    const target = typeof item === 'string' ? item : item.path
    const isFile = typeof item === 'string' ? false : item.isFile
    paths.push(target)
    if (isFile) {
      args.push('--ro-bind', '/dev/null', target)
    } else {
      args.push('--tmpfs', target)
    }
  }
  args.push('--', ...command)
  return {
    program: bwrapBinary,
    args,
    backend: 'bubblewrap',
    hiddenPaths: paths
  }
}

/** Pure Seatbelt profile builder for macOS `sandbox-exec`. */
export function buildSeatbeltProfile(hiddenPaths: readonly string[]): string {
  const rules = hiddenPaths.map((target) => {
    const escaped = target.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    return `(deny file-read* (subpath "${escaped}"))`
  })
  return ['(version 1)', '(allow default)', ...rules].join('\n')
}

export function buildSeatbeltSandboxCommand(
  command: readonly string[],
  hiddenPaths: readonly string[],
  sandboxExecBinary = '/usr/bin/sandbox-exec'
): SandboxCommandSpec {
  const profile = buildSeatbeltProfile(hiddenPaths)
  return {
    program: sandboxExecBinary,
    args: ['-p', profile, ...command],
    backend: 'seatbelt',
    hiddenPaths: [...hiddenPaths]
  }
}

async function probeBinary(program: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawnProcess({
        program,
        args,
        stdio: 'ignore'
      })
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // Ignore kill errors.
        }
        resolve(false)
      }, 3_000)
      child.on('error', () => {
        clearTimeout(timer)
        resolve(false)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        resolve(code === 0)
      })
    } catch {
      resolve(false)
    }
  })
}

let cachedProbe: { platform: NodeJS.Platform; backend: AgentSecretSandboxBackend } | null = null

export async function probeAgentSecretSandbox(
  orcaVaultDirs: readonly string[] = []
): Promise<AgentSecretSandboxStatus> {
  const platform = process.platform
  const hiddenPaths = await collectSensitiveCredentialPaths({ orcaVaultDirs })

  if (!cachedProbe || cachedProbe.platform !== platform) {
    if (platform === 'linux') {
      const ok = await probeBinary('bwrap', [
        '--dev-bind',
        '/',
        '/',
        '--unshare-pid',
        '--proc',
        '/proc',
        '--',
        'true'
      ])
      cachedProbe = { platform, backend: ok ? 'bubblewrap' : 'none' }
    } else if (platform === 'darwin') {
      const ok = await probeBinary('/usr/bin/sandbox-exec', [
        '-p',
        '(version 1)(allow default)',
        '/usr/bin/true'
      ])
      cachedProbe = { platform, backend: ok ? 'seatbelt' : 'none' }
    } else {
      cachedProbe = { platform, backend: 'none' }
    }
  }

  if (cachedProbe.backend === 'bubblewrap') {
    return {
      available: true,
      backend: 'bubblewrap',
      platform,
      pidIsolation: true,
      hiddenPaths,
      detail: `Active via Linux Bubblewrap (PID namespace + ${hiddenPaths.length} credential path(s) hidden).`
    }
  }
  if (cachedProbe.backend === 'seatbelt') {
    return {
      available: true,
      backend: 'seatbelt',
      platform,
      pidIsolation: false,
      hiddenPaths,
      detail: `Active via macOS Seatbelt (${hiddenPaths.length} credential path(s) read-denied).`
    }
  }
  return {
    available: false,
    backend: 'none',
    platform,
    pidIsolation: false,
    hiddenPaths,
    detail:
      platform === 'linux'
        ? 'Bubblewrap (bwrap) is not available or blocked by kernel userns policy.'
        : platform === 'darwin'
          ? 'macOS sandbox-exec is unavailable.'
          : 'OS-level credential-path sandboxing is not yet supported on Windows; Orca still seals secrets in main and scrubs outputs.'
  }
}

export async function wrapCommandInAgentSecretSandbox(
  command: readonly string[],
  orcaVaultDirs: readonly string[] = []
): Promise<{ ok: true; spec: SandboxCommandSpec } | { ok: false; detail: string }> {
  const status = await probeAgentSecretSandbox(orcaVaultDirs)
  if (!status.available) {
    return { ok: false, detail: status.detail }
  }
  if (status.backend === 'bubblewrap') {
    const entries = await collectSensitiveCredentialEntries({ orcaVaultDirs })
    return { ok: true, spec: buildBubblewrapSandboxCommand(command, entries) }
  }
  return { ok: true, spec: buildSeatbeltSandboxCommand(command, status.hiddenPaths) }
}
