/**
 * OS-level Agent Secret Shield: surgically hides selected CLI credential directories, workspace
 * files matching `hard` protection rules, and Orca's own sealed vaults from agent shells.
 */
import { runProcessSync, spawnProcess } from '@orca/process-host'
import {
  createDefaultAgentSecretShieldConfig,
  type AgentSecretShieldConfig,
  type HomeCredentialPathOption
} from './file-protection-rules'
import {
  collectHomeCredentialPathOptions,
  collectSensitiveCredentialEntries,
  collectSensitiveCredentialPaths,
  scanWorkspaceProtectedFilesSync,
  type SandboxHiddenEntry
} from './workspace-file-scanner'

export {
  collectHomeCredentialPathOptions,
  collectSensitiveCredentialEntries,
  collectSensitiveCredentialEntriesSync,
  collectSensitiveCredentialPaths,
  isSafeRelativeHomeSubpath,
  scanWorkspaceProtectedFilesSync,
  type CollectSensitiveCredentialOptions,
  type SandboxHiddenEntry,
  type WorkspaceProtectedFilesScan
} from './workspace-file-scanner'

export type AgentSecretSandboxBackend = 'bubblewrap' | 'seatbelt' | 'none'

export type AgentSecretSandboxStatus = {
  available: boolean
  backend: AgentSecretSandboxBackend
  platform: NodeJS.Platform
  pidIsolation: boolean
  hiddenPaths: string[]
  detail: string
  enabled?: boolean
  config?: AgentSecretShieldConfig
  homePathOptions?: HomeCredentialPathOption[]
}

export type SandboxHiddenTarget = string | SandboxHiddenEntry

export type SandboxCommandSpec = {
  program: string
  args: string[]
  backend: AgentSecretSandboxBackend
  hiddenPaths: string[]
}

export type BubblewrapSandboxOptions = {
  bwrapBinary?: string
  isolatePid?: boolean
}

/** Pure argv builder for Linux Bubblewrap (tested directly without spawning bwrap). */
export function buildBubblewrapSandboxCommand(
  command: readonly string[],
  hiddenPaths: readonly SandboxHiddenTarget[],
  bwrapOrOptions: string | BubblewrapSandboxOptions = {}
): SandboxCommandSpec {
  const bwrapBinary =
    typeof bwrapOrOptions === 'string' ? bwrapOrOptions : (bwrapOrOptions.bwrapBinary ?? 'bwrap')
  const isolatePid =
    typeof bwrapOrOptions === 'string' ? false : (bwrapOrOptions.isolatePid ?? false)

  const args: string[] = ['--dev-bind', '/', '/']
  if (isolatePid) {
    args.push('--unshare-pid', '--proc', '/proc')
  }
  args.push('--die-with-parent')

  const seen = new Set<string>()
  const paths: string[] = []
  for (const item of hiddenPaths) {
    const target = typeof item === 'string' ? item : item.path
    if (seen.has(target)) {
      continue
    }
    seen.add(target)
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
export function buildSeatbeltProfile(
  hiddenPaths: readonly string[],
  denyRegexes: readonly string[] = []
): string {
  const rules: string[] = []
  const seen = new Set<string>()
  for (const target of hiddenPaths) {
    if (seen.has(target)) {
      continue
    }
    seen.add(target)
    const escaped = target.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    rules.push(`(deny file-read* (subpath "${escaped}"))`)
  }
  for (const regex of denyRegexes) {
    const escaped = regex.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    rules.push(`(deny file-read* (regex #"${escaped}"))`)
  }
  return ['(version 1)', '(allow default)', ...rules].join('\n')
}

export function buildSeatbeltSandboxCommand(
  command: readonly string[],
  hiddenPaths: readonly string[],
  sandboxExecBinary = '/usr/bin/sandbox-exec',
  denyRegexes: readonly string[] = []
): SandboxCommandSpec {
  const profile = buildSeatbeltProfile(hiddenPaths, denyRegexes)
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
      const child = spawnProcess({ program, args, stdio: 'ignore' })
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

function probeBinarySync(program: string, args: string[]): boolean {
  try {
    return runProcessSync({ program, args, stdio: 'ignore', timeoutMs: 3_000 }).code === 0
  } catch {
    return false
  }
}

/** Synchronous cached probe used when supervised provider launches run before async startup finishes. */
export function probeAgentSecretSandboxBackendSync(): AgentSecretSandboxBackend {
  const platform = process.platform
  if (cachedProbe && cachedProbe.platform === platform) {
    return cachedProbe.backend
  }
  let backend: AgentSecretSandboxBackend = 'none'
  if (platform === 'linux') {
    backend = probeBinarySync('bwrap', ['--dev-bind', '/', '/', '--', 'true'])
      ? 'bubblewrap'
      : 'none'
  } else if (platform === 'darwin') {
    backend = probeBinarySync('/usr/bin/sandbox-exec', [
      '-p',
      '(version 1)(allow default)',
      '/usr/bin/true'
    ])
      ? 'seatbelt'
      : 'none'
  }
  cachedProbe = { platform, backend }
  return backend
}

export async function probeAgentSecretSandbox(
  orcaVaultDirs: readonly string[] = [],
  config: AgentSecretShieldConfig = createDefaultAgentSecretShieldConfig(),
  extraHomeSubpaths: readonly string[] = []
): Promise<AgentSecretSandboxStatus> {
  const platform = process.platform
  const [hiddenPaths, homePathOptions] = await Promise.all([
    collectSensitiveCredentialPaths({
      orcaVaultDirs,
      disabledHomeSubpaths: config.disabledHomeSubpaths,
      extraHomeSubpaths
    }),
    collectHomeCredentialPathOptions({
      disabledHomeSubpaths: config.disabledHomeSubpaths,
      extraHomeSubpaths
    })
  ])

  if (!cachedProbe || cachedProbe.platform !== platform) {
    if (platform === 'linux') {
      const ok = await probeBinary('bwrap', ['--dev-bind', '/', '/', '--', 'true'])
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

  const hardRuleCount = config.fileRules.filter((r) => r.enabled && r.mode === 'hard').length
  const softRuleCount = config.fileRules.filter((r) => r.enabled && r.mode === 'soft-scrub').length

  if (cachedProbe.backend === 'bubblewrap') {
    return {
      available: true,
      backend: 'bubblewrap',
      platform,
      pidIsolation: config.isolatePid,
      hiddenPaths,
      homePathOptions,
      config,
      detail: `Linux Bubblewrap ready (${hiddenPaths.length} home path(s), ${hardRuleCount} hard rule(s), ${softRuleCount} soft+scrub rule(s)${config.isolatePid ? ', PID isolated' : ''}).`
    }
  }
  if (cachedProbe.backend === 'seatbelt') {
    return {
      available: true,
      backend: 'seatbelt',
      platform,
      pidIsolation: false,
      hiddenPaths,
      homePathOptions,
      config,
      detail: `macOS Seatbelt ready (${hiddenPaths.length} home path(s), ${hardRuleCount} hard rule(s), ${softRuleCount} soft+scrub rule(s)).`
    }
  }
  return {
    available: false,
    backend: 'none',
    platform,
    pidIsolation: false,
    hiddenPaths,
    homePathOptions,
    config,
    detail:
      platform === 'linux'
        ? 'Bubblewrap (bwrap) is unavailable; Soft + Scrub harness protection still works.'
        : platform === 'darwin'
          ? 'macOS sandbox-exec is unavailable; Soft + Scrub harness protection still works.'
          : 'OS-level Hard sandboxing is unavailable on Windows; Soft + Scrub harness protection and sealed vaults still work.'
  }
}

export async function wrapCommandInAgentSecretSandbox(
  command: readonly string[],
  orcaVaultDirs: readonly string[] = [],
  options: {
    config?: AgentSecretShieldConfig
    cwd?: string
    extraHomeSubpaths?: readonly string[]
  } = {}
): Promise<{ ok: true; spec: SandboxCommandSpec } | { ok: false; detail: string }> {
  const config = options.config ?? createDefaultAgentSecretShieldConfig()
  const extraHomeSubpaths = options.extraHomeSubpaths ?? []
  const status = await probeAgentSecretSandbox(orcaVaultDirs, config, extraHomeSubpaths)
  if (!status.available) {
    return { ok: false, detail: status.detail }
  }
  const workspaceScan = options.cwd
    ? scanWorkspaceProtectedFilesSync(options.cwd, config.fileRules)
    : null
  const hasHardRules = config.fileRules.some((r) => r.enabled && r.mode === 'hard')
  if (hasHardRules && workspaceScan?.truncated) {
    return {
      ok: false,
      detail:
        'Workspace scan hit the file-protection traversal limit; Hard isolation cannot guarantee coverage of omitted paths.'
    }
  }
  const workspaceHard = workspaceScan?.hardEntries ?? []
  if (status.backend === 'bubblewrap') {
    const homeEntries = await collectSensitiveCredentialEntries({
      orcaVaultDirs,
      disabledHomeSubpaths: config.disabledHomeSubpaths,
      extraHomeSubpaths
    })
    return {
      ok: true,
      spec: buildBubblewrapSandboxCommand(command, [...homeEntries, ...workspaceHard], {
        isolatePid: config.isolatePid
      })
    }
  }
  const hiddenPaths = [...status.hiddenPaths, ...workspaceHard.map((e) => e.path)]
  return { ok: true, spec: buildSeatbeltSandboxCommand(command, hiddenPaths) }
}
