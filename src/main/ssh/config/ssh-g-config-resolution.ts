import type { StdioOptions } from 'node:child_process'
import type { ProcessResult } from '@orca/process-host/process-spec'
import { resolveWindowsPathExecutableAsync } from '@orca/process-host/windows-path-executable'
import { access, readdir, readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { homedir, userInfo } from 'node:os'
import { resolveSshConfigHomePath } from './ssh-config-path-expansion'
import { expandIdentityFileTokens } from './ssh-identity-file-tokens'
import { mergePersistedWindowsPathAsync } from '../../pty/environment/windows-environment-path'
import { createWindowsAppPathSnapshot } from '../../pty/environment/windows-app-path'
import {
  runReadOnlyProbe,
  WORKER_START_ALLOWANCE_MS
} from '../../git/command-runner/process-capture/windows-worker-probe'

export type SshResolvedConfig = {
  hostname: string
  canonicalizeHostname?: 'yes' | 'always'
  user?: string
  port: number
  identityFile: string[]
  identityAgent?: string
  /** The client reports the option even when its provider is disabled. */
  supportsSecurityKeyProvider?: boolean
  identitiesOnly: boolean
  forwardAgent: boolean
  /** Explicit OpenSSH ForwardAgent socket path or $ENV_VAR (non-yes/non-no); honored by system ssh, never mapped to ssh2's default agent. */
  forwardAgentSocket?: string
  /** Includes system GSSAPI defaults except HOME-divergent -F resolution, which skips site config. */
  gssapiAuthentication?: boolean
  proxyCommand?: string
  proxyUseFdpass: boolean
  proxyJump?: string
  controlMaster: string
  controlPath?: string
  controlPersist: string
  /** May hold the literal `none`, which OpenSSH prints for an explicit opt-out. */
  userKnownHostsFiles: string[]
  globalKnownHostsFiles: string[]
  knownHostsCommand?: string
  strictHostKeyChecking: string
  hostKeyAlias?: string
  hashKnownHosts: boolean
  updateHostKeys: string
}

const SSH_G_TIMEOUT_MS = 5000

/** Win32-OpenSSH can stall after writing to a synchronous stderr pipe, seen when Orca runs under an sshd session (#61551); POSIX keeps 'pipe' for the worker launcher. */
export const SSH_G_STDIO: StdioOptions =
  process.platform === 'win32' ? ['pipe', 'pipe', 'overlapped'] : 'pipe'

function passwdHomeSshConfigPath(): string {
  try {
    return join(userInfo().homedir, '.ssh', 'config')
  } catch {
    return join(homedir(), '.ssh', 'config')
  }
}

export async function sshConfigFileOverride(): Promise<string | null> {
  // OpenSSH uses passwd home, Node uses HOME. Pin an existing divergent picker config with -F; matching homes retain system config. Missing files cannot use -F (exit255).
  const homeConfigPath = join(homedir(), '.ssh', 'config')
  if (
    homeConfigPath !== passwdHomeSshConfigPath() &&
    (await access(homeConfigPath).then(
      () => true,
      () => false
    ))
  ) {
    return homeConfigPath
  }
  return null
}

export async function sshGArgsForHost(host: string, configFile?: string | null): Promise<string[]> {
  const file = configFile === undefined ? await sshConfigFileOverride() : configFile
  return [...(file ? ['-F', file] : []), '-G', '--', host]
}

/** OpenSSH's system-wide client config, which `-F` excludes along with the per-user one. */
const SITE_SSH_CONFIG_FILES =
  process.platform === 'win32'
    ? [join(process.env.ProgramData ?? 'C:\\ProgramData', 'ssh', 'ssh_config')]
    : ['/etc/ssh/ssh_config']

const STRICT_HOST_KEY_DIRECTIVE = /^\s*stricthostkeychecking\b/i
const INCLUDE_DIRECTIVE = /^\s*include(?:\s*=\s*|\s+)(.+?)\s*$/i
/** Glob syntax OpenSSH honours that expandSiteInclude does not expand; `*` is handled separately. */
const OTHER_GLOB_METACHARACTER = /[?[\]]/

/** -F hides site config, so inspect it separately. Only demonstrable absence of host-key policy permits relaxation; unreadable files, unsupported Includes or any directive remain uncertain. */
export async function siteConfigMayRestrictHostKeys(
  files: readonly string[] = SITE_SSH_CONFIG_FILES
): Promise<boolean> {
  const seen = new Set<string>()
  const pending = [...files]
  // Use one fixed SSHDIR base for all Includes, matching OpenSSH10.2p1. Multiple root directories would need per-root bases.
  const siteConfigDir = dirname(files[0] ?? SITE_SSH_CONFIG_FILES[0])
  // Bounded so an Include cycle cannot spin; OpenSSH allows nesting, we only need "any mention".
  for (let visited = 0; pending.length > 0 && visited < 32; visited += 1) {
    const file = pending.shift()
    if (!file || seen.has(file)) {
      continue
    }
    seen.add(file)
    let contents: string
    try {
      contents = await readFile(file, 'utf-8')
    } catch (error) {
      // Absent is a real answer: no file, no site policy. Anything else is doubt, so stay strict.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        continue
      }
      return true
    }
    for (const line of contents.split(/\r?\n/)) {
      if (STRICT_HOST_KEY_DIRECTIVE.test(line)) {
        return true
      }
      const include = INCLUDE_DIRECTIVE.exec(line)
      if (include) {
        const expanded = await expandSiteInclude(include[1], siteConfigDir)
        if (expanded === null) {
          return true
        }
        pending.push(...expanded)
      }
    }
  }
  // Ran out of budget with files still queued: unresolved, so doubt wins.
  return pending.length > 0
}

/** Preserve quoted/escaped spaces as measured on POSIX and Windows OpenSSH. Windows backslashes separate paths; unsupported POSIX escape/glob layers return uncertainty rather than a false absent path. */
export function splitIncludeArguments(
  pattern: string,
  backslashIsSeparator: boolean = process.platform === 'win32'
): string[] | null {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let started = false
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]
    if (char === '\\' && /\s/.test(pattern[index + 1] ?? '')) {
      // An escaped space, honoured on both platforms.
      current += pattern[index + 1]
      index += 1
      started = true
    } else if (char === '\\' && !backslashIsSeparator) {
      // POSIX: this escapes the next character and we do not emulate that. See the header.
      return null
    } else if (quote ? char === quote : char === '"' || char === "'") {
      quote = quote ? null : (char as '"' | "'")
      started = true
    } else if (!quote && /\s/.test(char)) {
      if (started) {
        tokens.push(current)
      }
      current = ''
      started = false
    } else {
      current += char
      started = true
    }
  }
  // Unterminated quotes invalidate OpenSSH config; no trusted path can be inferred.
  if (quote) {
    return null
  }
  if (started) {
    tokens.push(current)
  }
  return tokens
}

async function expandSiteInclude(pattern: string, baseDir: string): Promise<string[] | null> {
  const resolved: string[] = []
  const tokens = splitIncludeArguments(pattern)
  if (tokens === null) {
    return null
  }
  for (const token of tokens) {
    // Unsupported ~/% expansion must remain uncertain; literal paths would falsely imply absent policy.
    if (token.startsWith('~') || token.includes('%')) {
      return null
    }
    const absolute = isAbsolute(token) ? token : join(baseDir, token)
    // Unexpanded ?/[] globs must remain uncertain, not literal missing paths.
    if (OTHER_GLOB_METACHARACTER.test(absolute)) {
      return null
    }
    const star = absolute.indexOf('*')
    if (star === -1) {
      resolved.push(absolute)
      continue
    }
    // Only the trailing `dir/*` form OpenSSH ships by default is expanded; anything fancier is doubt.
    // win32 join() rewrites `/` as `\`, so check both separators.
    const dir = dirname(absolute.slice(0, star + 1))
    if (/[\\/]/.test(absolute.slice(star + 1))) {
      return null
    }
    try {
      const entries = await readdir(dir)
      resolved.push(...entries.map((entry) => join(dir, entry)))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        return null
      }
    }
  }
  return resolved
}

// Delegate Include/Match/wildcard resolution to OpenSSH rather than duplicate its rules.
export async function resolveWithSshG(
  host: string,
  {
    username,
    signal,
    configFile
  }: { username?: string; signal?: AbortSignal; configFile?: string | null } = {}
): Promise<SshResolvedConfig | null> {
  const args = await sshGArgsForHost(host, configFile)
  if (username) {
    const result = await launchSshG(['-l', username, ...args], signal)
    // OpenSSH refuses some usernames ssh2 accepts, such as `jo(e)`; only a refusal gets the host-only answer.
    if (!result?.code || result.timedOut || signal?.aborted) {
      return parseSshGResult(result)
    }
  }
  return runSshG(args, signal)
}

/** `ssh` with `-G` among `args`: prints the resolved config and exits, never connecting. */
export async function runSshG(
  args: string[],
  signal?: AbortSignal,
  sshPath?: string
): Promise<SshResolvedConfig | null> {
  return parseSshGResult(await launchSshG(args, signal, sshPath))
}

function sshConfigDeadline(signal: AbortSignal, platform: NodeJS.Platform = process.platform) {
  // The worker still limits each command to five seconds after spawn.
  // Its pending launch can wait separately for a Windows worker slot.
  const startup = platform === 'win32' ? WORKER_START_ALLOWANCE_MS : 0
  return AbortSignal.any([signal, AbortSignal.timeout(startup + SSH_G_TIMEOUT_MS)])
}

/** Retry a transient failure once within the same deadline. */
export async function resolveSelectedSshConfig(
  args: string[],
  signal: AbortSignal,
  sshPath: string,
  platform: NodeJS.Platform = process.platform
): Promise<SshResolvedConfig | null> {
  const configSignal = sshConfigDeadline(signal, platform)
  for (let attempt = 0; attempt < 2 && !configSignal.aborted; attempt++) {
    const result = await launchSshG(args, configSignal, sshPath)
    if (configSignal.aborted || result?.timedOut || result?.stdoutTruncated) {
      return null
    }
    const config = parseSshGResult(result)
    if (config?.hostname) {
      return config
    }
  }
  return null
}

/** Only an explicit unsupported-option response permits omitting the provider override. */
export async function supportsKnownHostsCommand(
  sshPath: string,
  signal: AbortSignal
): Promise<boolean> {
  const deadline = sshConfigDeadline(signal)
  const result = await launchSshG(
    ['-F', 'none', '-G', '-o', 'KnownHostsCommand=none', '--', 'localhost'],
    deadline,
    sshPath
  )
  deadline.throwIfAborted()
  if (
    result &&
    result.code !== null &&
    !result.signal &&
    !result.timedOut &&
    !result.outputTruncated &&
    !result.stdoutTruncated &&
    !result.stderrTruncated
  ) {
    if (result.code === 0 && parseSshGOutput(result.stdout).hostname) {
      return true
    }
    if (
      result.code !== 0 &&
      /bad configuration option:\s*knownhostscommand\b/i.test(result.stderr)
    ) {
      return false
    }
  }
  throw new Error(
    'Host key verification failed: could not determine SSH host key provider support.'
  )
}

function parseSshGResult(result: ProcessResult | null): SshResolvedConfig | null {
  return result?.code === 0 && !result.timedOut ? parseSshGOutput(result.stdout) : null
}

async function launchSshG(
  args: string[],
  signal?: AbortSignal,
  sshPath?: string
): Promise<ProcessResult | null> {
  // -- prevents option injection; process-host hides console windows and bounds this probe (#10488).
  try {
    const env = createWindowsAppPathSnapshot(process.env)
    // Async only: a sync merge without the registry addon would cache an empty PATH for the ssh spawns that follow.
    await mergePersistedWindowsPathAsync(env)
    // Every connection attempt runs this.
    return await runReadOnlyProbe({
      // Honor the user's explicit ssh override; otherwise PATH ssh, which may be newer than the system one.
      // Resolved from the inherited PATH, so the merged one cannot select another ssh.
      program:
        sshPath ||
        process.env.ORCA_SYSTEM_SSH_PATH ||
        (await resolveWindowsPathExecutableAsync('ssh')),
      args,
      env,
      stdio: SSH_G_STDIO,
      timeoutMs: SSH_G_TIMEOUT_MS,
      signal
    })
  } catch {
    return null
  }
}

export function parseSshGOutput(stdout: string): SshResolvedConfig {
  const map = new Map<string, string>()
  const rawIdentityFiles: string[] = []

  for (const line of stdout.split('\n')) {
    const spaceIdx = line.indexOf(' ')
    if (spaceIdx === -1) {
      continue
    }
    const key = line.slice(0, spaceIdx).toLowerCase()
    const value = line.slice(spaceIdx + 1).trim()
    if (key === 'identityfile') {
      // `IdentityFile none` loads no key; it is not a path.
      if (value.toLowerCase() !== 'none') {
        rawIdentityFiles.push(value)
      }
    } else {
      map.set(key, value)
    }
  }

  // Tokens need hostname/user/port, which ssh -G may print after identityfile lines.
  const identityFiles = rawIdentityFiles.map((value) =>
    resolveSshConfigHomePath(expandIdentityFileTokens(value, map))
  )
  return buildSshResolvedConfig(map, identityFiles)
}

/**
 * `userknownhostsfile` / `globalknownhostsfile` arrive as one space-separated line; a path
 * containing spaces is double-quoted. Older OpenSSH leaves `~` unexpanded, newer expands it.
 */
function parseKnownHostsFileList(value: string | undefined): string[] {
  if (!value) {
    return []
  }
  const paths: string[] = []
  let current = ''
  let inQuotes = false
  let hasToken = false
  for (const char of value) {
    if (char === '"') {
      inQuotes = !inQuotes
      hasToken = true
      continue
    }
    if (!inQuotes && /\s/.test(char)) {
      if (hasToken) {
        paths.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    current += char
    hasToken = true
  }
  if (hasToken) {
    paths.push(current)
  }
  return paths.map(resolveSshConfigHomePath)
}

function buildSshResolvedConfig(
  map: Map<string, string>,
  identityFiles: string[]
): SshResolvedConfig {
  // OpenSSH prints none for absent proxies; never spawn it as a command.
  const rawProxy = map.get('proxycommand')
  const proxyCommand = rawProxy && rawProxy !== 'none' ? rawProxy : undefined
  const rawJump = map.get('proxyjump')
  const proxyJump = rawJump && rawJump !== 'none' ? rawJump : undefined
  const rawIdentityAgent = map.get('identityagent')
  const identityAgent = rawIdentityAgent ? resolveSshConfigHomePath(rawIdentityAgent) : undefined
  const rawControlPath = map.get('controlpath')
  const provider = map.get('knownhostscommand')
  const controlPath =
    rawControlPath && rawControlPath !== 'none'
      ? resolveSshConfigHomePath(rawControlPath)
      : undefined

  const rawForwardAgent = map.get('forwardagent')?.trim()
  const canonical = map.get('canonicalizehostname')
  const lowerForwardAgent = rawForwardAgent?.toLowerCase()
  const forwardAgent = lowerForwardAgent === 'yes'
  const forwardAgentSocket =
    rawForwardAgent && lowerForwardAgent !== 'yes' && lowerForwardAgent !== 'no'
      ? rawForwardAgent
      : undefined

  return {
    hostname: map.get('hostname') ?? '',
    canonicalizeHostname:
      canonical === 'always'
        ? 'always'
        : canonical === 'yes' || canonical === 'true'
          ? 'yes'
          : undefined,
    user: map.get('user') || undefined,
    port: Number.parseInt(map.get('port') ?? '22', 10),
    identityFile: identityFiles,
    identityAgent,
    supportsSecurityKeyProvider: map.has('securitykeyprovider'),
    identitiesOnly: map.get('identitiesonly') === 'yes',
    forwardAgent,
    forwardAgentSocket,
    gssapiAuthentication: map.get('gssapiauthentication') === 'yes',
    proxyCommand,
    proxyUseFdpass: map.get('proxyusefdpass') === 'yes',
    proxyJump,
    controlMaster: map.get('controlmaster') ?? 'no',
    controlPath,
    controlPersist: map.get('controlpersist') ?? 'no',
    userKnownHostsFiles: parseKnownHostsFileList(map.get('userknownhostsfile')),
    globalKnownHostsFiles: parseKnownHostsFileList(map.get('globalknownhostsfile')),
    knownHostsCommand: provider?.toLowerCase() === 'none' ? undefined : provider,
    // OpenSSH's own default, so an unreadable line never resolves laxer than ssh would.
    strictHostKeyChecking: map.get('stricthostkeychecking') ?? 'ask',
    hostKeyAlias: map.get('hostkeyalias') || undefined,
    hashKnownHosts: map.get('hashknownhosts') === 'yes',
    updateHostKeys: map.get('updatehostkeys') ?? 'no'
  }
}
