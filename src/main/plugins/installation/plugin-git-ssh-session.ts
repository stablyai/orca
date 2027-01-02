import { createHash, randomBytes } from 'node:crypto'
import { access, lstat, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  extractOpenSshExecutable,
  GIT_SSH_CONFIG_ARGS,
  mergeOpenSshCommandOptions,
  parseGitSshConfig
} from '#shared/git/commands/git-ssh-policy-env'
import { pluginGitResolveUrlArgs } from '#shared/plugins/installation/plugin-git-arguments'
import { hasAsciiControlChar, parsePluginGitUrl } from '#shared/plugins/installation/plugin-git-url'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import {
  nonInteractiveGitEnv,
  offlineGitEnv
} from '../../git/command-runner/git-environment/git-process-env'
import {
  createAbortError,
  raceWithSignal
} from '../../git/command-runner/process-capture/abort-error'

const PROBE_TIMEOUT_MS = 120_000
const SOCKET_SUFFIX_BUDGET = 18
const CONTROL_PERSIST_SECONDS = 60
const STOP_TIMEOUT_MS = 5_000
const DEFAULT_NON_INTERACTIVE_SSH = 'ssh -o BatchMode=yes'
const MAX_LOGGED_SKIP_REASONS = 256
const PROCESS_INSTANCE_TOKEN = randomBytes(8).toString('hex')
const RESERVED_SCHEMES = new Set(['file', 'ext', 'git', 'http', 'https', 'ftp', 'ftps', 'ssh'])
const USERLESS_SCP_PATTERN = /^([A-Za-z0-9][A-Za-z0-9._-]+):([^:\s\\].*)$/
const ENCODED_BAD_SEGMENT = /^(?:\.|%2e){1,2}$|%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i
// OpenSSH short options that take a value (excluding -S/-o handled explicitly).
const OPENSSH_VALUE_SHORT_OPTIONS = new Set('bBcDEeFIiJLlmOpPQRWw')
const DISALLOWED_OPENSSH_OPTIONS = new Set(['controlmaster', 'controlpath', 'controlpersist'])

export type PluginGitSshSession = { socketPath: string; sshCommand: string; sshExecutable: string }
export type PluginGitTransport =
  | { protocol: 'https'; blobless: true; noOpSshCommand?: string; sshSession?: undefined }
  | { protocol: 'ssh'; blobless: true; sshSession: PluginGitSshSession; noOpSshCommand?: undefined }
  | {
      protocol: 'ssh' | 'other'
      blobless: false
      reason: string
      sshSession?: undefined
      noOpSshCommand?: undefined
    }

type ResolvedTarget =
  | { protocol: 'https' }
  | { protocol: 'ssh'; host: string; port: string; username: string }
type TransportEnvOptions = { platform?: NodeJS.Platform; uid?: number; env?: NodeJS.ProcessEnv }

const activeSockets = new Map<string, string>()
const establishing = new Map<string, Promise<void>>()
const loggedBloblessSkipReasons = new Set<string>()
const skipTransport = (reason: string, protocol: 'ssh' | 'other' = 'ssh'): PluginGitTransport => ({
  protocol,
  blobless: false,
  reason
})

/** Parses `ls-remote --get-url` output, allowing userless SCP aliases rewritten by Git config. */
export function parseResolvedPluginGitUrl(raw: string): ResolvedTarget | null {
  const parsed = parsePluginGitUrl(raw)
  if (parsed) {
    return parsed.protocol === 'https'
      ? { protocol: 'https' }
      : { protocol: 'ssh', host: parsed.host, port: parsed.port, username: parsed.decodedUsername }
  }
  const trimmed = hasAsciiControlChar(raw) ? '' : raw.trim()
  if (!trimmed || /:\/\/|::|[\\?#]/.test(trimmed)) {
    return null
  }
  const match = USERLESS_SCP_PATTERN.exec(trimmed)
  const host = match?.[1]?.toLowerCase() ?? ''
  const rawPath = match?.[2] ?? ''
  if (
    host.length < 2 ||
    host.includes('..') ||
    RESERVED_SCHEMES.has(host) ||
    /[^\S ]/.test(rawPath) ||
    rawPath.split('/').some((part) => part.length > 0 && ENCODED_BAD_SEGMENT.test(part))
  ) {
    return null
  }
  return { protocol: 'ssh', host, port: '', username: '' }
}

function tokenizeShellWords(input: string): string[] | null {
  const words: string[] = []
  const token = /[ \t]+|(?:'([^']*)'|"((?:\\.|[^"\\])*)"|((?:\\.|[^ \t'"\\])+))/g
  let pos = 0
  let current = ''
  let inWord = false
  while (pos < input.length) {
    token.lastIndex = pos
    const match = token.exec(input)
    if (!match || match.index !== pos) {
      return null
    }
    pos = token.lastIndex
    if (!match[0].trim()) {
      if (inWord) {
        words.push(current)
        current = ''
        inWord = false
      }
      continue
    }
    current +=
      match[1] ??
      match[2]?.replace(/\\(["\\])/g, '$1') ??
      (match[3] ?? '').replace(/\\(.)/g, '$1')
    inWord = true
  }
  return inWord ? [...words, current] : words
}

/** True when an OpenSSH command sets `-v` (holds ControlPersist stderr open) or control flags. */
export function hasDisallowedOpenSshControlOrVerboseArgs(command: string): boolean {
  const words = tokenizeShellWords(command)
  if (!words) {
    return true
  }
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i]
    if (!word || word === '--' || !word.startsWith('-') || word === '-') {
      break
    }
    for (let j = 1; j < word.length; j += 1) {
      const flag = word.charAt(j)
      if (flag === 'v' || flag === 'S' || flag === 'M') {
        return true
      }
      if (flag === 'o') {
        const hasTail = j + 1 < word.length
        if (!hasTail) {
          i += 1
        }
        const value = hasTail ? word.slice(j + 1) : words[i]
        const cleaned = value?.trim().replace(/^["']|["']$/g, '') ?? ''
        const keyword = /^([A-Za-z0-9]+)(?:[=\s]|$)/.exec(cleaned)?.[1]?.toLowerCase() ?? ''
        if (value === undefined || DISALLOWED_OPENSSH_OPTIONS.has(keyword)) {
          return true
        }
        break
      }
      if (OPENSSH_VALUE_SHORT_OPTIONS.has(flag)) {
        if (j + 1 === word.length) {
          i += 1
        }
        break
      }
    }
  }
  return false
}

export async function resolvePluginControlSocketPath(
  authorityKey: string,
  options?: TransportEnvOptions & { tempDir?: string }
): Promise<string | null> {
  const platform = options?.platform ?? process.platform
  const uid = options?.uid ?? process.getuid?.()
  if (platform === 'win32' || uid === undefined) {
    return null
  }
  const env = options?.env ?? process.env
  const maxLength = (platform === 'darwin' ? 104 : 108) - SOCKET_SUFFIX_BUDGET
  const hash = createHash('sha256')
    .update(`${PROCESS_INSTANCE_TOKEN}\0${authorityKey}`)
    .digest('hex')
    .slice(0, 16)
  const xdg = env.XDG_RUNTIME_DIR
  const dirs = new Set([
    ...(xdg && isAbsolute(xdg) ? [join(xdg, 'orca-ssh')] : []),
    join(options?.tempDir ?? tmpdir(), `orca-ssh-${uid}`),
    join('/tmp', `orca-ssh-${uid}`)
  ])
  for (const dir of dirs) {
    const socketPath = join(dir, `pg-${hash}`)
    // OpenSSH expands ${VAR} in -S even when single-quoted; reject $ and control chars.
    const invalid =
      !isAbsolute(socketPath) ||
      hasAsciiControlChar(socketPath) ||
      socketPath.includes('$') ||
      Buffer.byteLength(socketPath, 'utf8') > maxLength
    if (invalid) {
      continue
    }
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      // Existing mkdir mode is ignored; lstat prevents symlink swaps and cross-user access.
      const st = await lstat(dir)
      if (st.isDirectory() && st.uid === uid && (st.mode & 0o077) === 0) {
        return socketPath
      }
    } catch {
      continue
    }
  }
  return null
}

const runOfflineProbe = (args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal) =>
  gitExecFileAsync(args, {
    cwd: tmpdir(),
    env,
    timeout: PROBE_TIMEOUT_MS,
    signal,
    terminationBarrier: true
  }).then(({ stdout }) => stdout)

export async function resolvePluginGitSshTransport(
  url: string,
  options: TransportEnvOptions & { allowedProtocols: string; shutdownSignal: AbortSignal }
): Promise<PluginGitTransport> {
  const parsed = parsePluginGitUrl(url)
  if (!parsed) {
    return skipTransport('invalid plugin Git URL', 'other')
  }
  const { uid, shutdownSignal } = options
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  // ls-remote is classified as network; nonInteractiveGitEnv skips redundant config probes.
  const rawResolved = await runOfflineProbe(
    pluginGitResolveUrlArgs(parsed.gitUrl),
    nonInteractiveGitEnv(offlineGitEnv(env, platform), platform),
    shutdownSignal
  )
  const resolved = parseResolvedPluginGitUrl(rawResolved.trim())
  if (!resolved) {
    return skipTransport('resolved URL uses an unsupported transport', 'other')
  }
  const allowed = new Set(options.allowedProtocols.split(':').filter(Boolean))
  if (!allowed.has(resolved.protocol)) {
    return skipTransport(
      `resolved protocol "${resolved.protocol}" is disallowed by GIT_ALLOW_PROTOCOL`,
      resolved.protocol === 'ssh' ? 'ssh' : 'other'
    )
  }
  if (resolved.protocol === 'https') {
    const useNoOp = platform !== 'win32' && !env.GIT_SSH_COMMAND && !env.GIT_SSH
    return {
      protocol: 'https',
      blobless: true,
      ...(useNoOp ? { noOpSshCommand: DEFAULT_NON_INTERACTIVE_SSH } : {})
    }
  }
  if (platform === 'win32' || env.GIT_SSH) {
    return skipTransport(
      platform === 'win32'
        ? 'Windows OpenSSH does not support shared SSH connections'
        : 'GIT_SSH does not support shared OpenSSH connections'
    )
  }
  const configured = env.GIT_SSH_COMMAND
    ? null
    : await runOfflineProbe([...GIT_SSH_CONFIG_ARGS], offlineGitEnv(env), shutdownSignal)
        .then(parseGitSshConfig)
        .catch((error: unknown) => {
          if (typeof error === 'object' && error !== null && 'code' in error && error.code === 1) {
            return parseGitSshConfig('')
          }
          throw error
        })
  const base = env.GIT_SSH_COMMAND || configured?.command || 'ssh'
  const variant = env.GIT_SSH_VARIANT ?? configured?.variant
  const sshExecutable = extractOpenSshExecutable(base)
  if (!sshExecutable || hasDisallowedOpenSshControlOrVerboseArgs(base)) {
    return skipTransport('configured SSH command cannot safely share an OpenSSH control socket')
  }
  // Key by pre-resolution alias, port, user and ssh command so multi-account aliases never collide.
  const authorityKey = JSON.stringify([resolved.host, resolved.port, resolved.username, base])
  const socketPath = await resolvePluginControlSocketPath(authorityKey, { platform, uid, env })
  if (!socketPath) {
    return skipTransport('unable to create a private SSH control socket directory')
  }
  // Override user LogLevel DEBUG so ControlPersist masters close stderr and never stall close.
  const escaped = quotePosixShell(socketPath.replaceAll('%', '%%'))
  const muxOptions = [
    ...(env.GIT_SSH_COMMAND ? [] : ['-o BatchMode=yes']),
    `-o LogLevel=INFO -o ControlMaster=auto -S ${escaped}`,
    `-o ControlPersist=${CONTROL_PERSIST_SECONDS} -o ServerAliveInterval=15`,
    '-o ServerAliveCountMax=3'
  ].join(' ')
  const sshCommand = mergeOpenSshCommandOptions(base, muxOptions, variant)
  return sshCommand
    ? { protocol: 'ssh', blobless: true, sshSession: { socketPath, sshCommand, sshExecutable } }
    : skipTransport('configured SSH command cannot safely share an OpenSSH control socket')
}

const controlSocketExists = (p: string): Promise<boolean> => access(p).then(() => true, () => false)

/** Serializes only the cold handshake per control socket so concurrent refreshes prompt once. */
export async function withPluginGitSshSocket<T>(
  session: PluginGitSshSession,
  signal: AbortSignal,
  run: () => Promise<T>,
  socketExists: (socketPath: string) => Promise<boolean> = controlSocketExists
): Promise<T> {
  const assertOpen = (): void => {
    if (signal.aborted) {
      throw createAbortError()
    }
  }
  for (;;) {
    assertOpen()
    const pending = establishing.get(session.socketPath)
    if (pending) {
      await raceWithSignal(pending, signal, createAbortError)
      continue
    }
    if (await socketExists(session.socketPath)) {
      assertOpen()
      activeSockets.set(session.socketPath, session.sshExecutable)
      return run()
    }
    // Re-check synchronously after async access() so two cold callers cannot both claim the gate.
    if (establishing.has(session.socketPath)) {
      continue
    }
    assertOpen()
    const gate = Promise.withResolvers<void>()
    establishing.set(session.socketPath, gate.promise)
    activeSockets.set(session.socketPath, session.sshExecutable)
    try {
      return await run()
    } finally {
      if (establishing.get(session.socketPath) === gate.promise) {
        establishing.delete(session.socketPath)
      }
      gate.resolve()
    }
  }
}

/** Stops every plugin Git ControlMaster started by this process so none outlive app quit. */
export async function closeAllPluginGitControlSockets(): Promise<void> {
  const entries = [...activeSockets.entries()]
  activeSockets.clear()
  await Promise.all(
    entries.map(([socketPath, sshExecutable]) =>
      runProcess({
        program: sshExecutable,
        args: ['-F', '/dev/null', '-S', socketPath.replaceAll('%', '%%'), '-O', 'exit', '--', 'x'],
        timeoutMs: STOP_TIMEOUT_MS
      })
        .catch(() => null)
        .finally(() => rm(socketPath, { force: true }).catch(() => {}))
    )
  )
}

export function logBloblessSkipOnce(url: string, reason: string): void {
  const key = `${url}\0${reason}`
  if (loggedBloblessSkipReasons.has(key)) {
    return
  }
  if (loggedBloblessSkipReasons.size >= MAX_LOGGED_SKIP_REASONS) {
    loggedBloblessSkipReasons.clear()
  }
  loggedBloblessSkipReasons.add(key)
  console.warn(`[plugins] skipping blobless Git fetch for ${url}: ${reason}`)
}
