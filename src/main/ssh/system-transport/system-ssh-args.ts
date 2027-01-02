import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { getControlSocketPath, type SystemSshResolvedConfig } from './ssh-control-socket'

export type SystemSshBuildArgsOptions = {
  configFile?: string
  resolvedConfig?: SystemSshResolvedConfig | null
  disableControlMaster?: boolean
  suppressOrcaControlMaster?: boolean
  gssapiOnly?: boolean
  nonInteractive?: boolean
  sharedLoginOnly?: boolean
  /** OpenSSH asks for a FIDO PIN and touch even under BatchMode. OpenSSH older than 8.2 rejects this option. */
  skipSecurityKeys?: boolean
  /** Keeps OpenSSH's channel-open failures on stderr even under a quieter configured LogLevel. */
  logChannelFailures?: boolean
  /** Only proven absence of a matching Host/Match block permits stored endpoint overrides; unknown keeps the alias authoritative. */
  aliasClaimedByConfig?: boolean
  /** Dial Orca's held `ssh -L` forward instead of the target's proxy. See `system-ssh-loopback-route`. */
  loopbackRoute?: SystemSshLoopbackRouteArgs
  /** Server-alive probes for a long-lived unmultiplexed process, which no ControlMaster watches. */
  keepAlive?: boolean
  /** Override the resolved system ssh binary for this connection (e.g. an `-sk`-capable OpenSSH). */
  sshPath?: string
  /** Environment overrides merged onto process.env for interactive system SSH spawns (e.g. SSH_ASKPASS). */
  env?: NodeJS.ProcessEnv
}

export type SystemSshLoopbackRouteArgs = {
  localPort: number
  hostKeyAlias: string
}

export function buildSshArgs(target: SshTarget, options?: SystemSshBuildArgsOptions): string[] {
  if (options?.sharedLoginOnly) {
    return sharedLoginOnlyArgs(getOrcaControlSocketPath(target, options))
  }
  const args: string[] = []

  if (options?.configFile) {
    args.push('-F', options.configFile)
  }
  args.push('-o', options?.gssapiOnly || options?.nonInteractive ? 'BatchMode=yes' : 'BatchMode=no')
  if (options?.skipSecurityKeys) {
    args.push('-o', 'SecurityKeyProvider=none')
  }
  if (options?.logChannelFailures) {
    // Why INFO: OpenSSH logs a refused forward channel at that level, below ERROR/QUIET.
    args.push('-o', 'LogLevel=INFO')
  }
  if (options?.gssapiOnly) {
    // Why: the probe must neither authenticate with a key nor open an OpenSSH
    // credential prompt; failure belongs to Orca's existing ssh2 prompt path.
    args.push('-o', 'GSSAPIAuthentication=yes')
    args.push('-o', 'PreferredAuthentications=gssapi-with-mic')
  }
  // OpenSSH rejects Orca's command if ssh_config also supplies a RemoteCommand.
  args.push('-T', '-o', 'RemoteCommand=none')

  // Reuse one SSH connection across execs to avoid a fresh handshake per command.
  const controlPath = getOrcaControlSocketPath(target, options)
  const forceDisableControlMaster =
    options?.disableControlMaster === true ||
    target.systemSshConnectionReuse === false ||
    (options?.gssapiOnly === true && controlPath === null)
  if (forceDisableControlMaster) {
    // Mux forwards outlive their client; also honor the target opt-out over broad Host * multiplexing.
    args.push('-S', 'none')
  } else if (controlPath) {
    args.push('-o', 'ControlMaster=auto')
    args.push('-o', `ControlPath=${controlPath}`)
    // Retain the idle master for reconnects without keeping a client process open.
    args.push('-o', 'ControlPersist=300')
  }
  if (options?.keepAlive || (!forceDisableControlMaster && controlPath)) {
    args.push('-o', 'ServerAliveInterval=15')
    args.push('-o', 'ServerAliveCountMax=3')
  }

  appendSshTargetDestinationArgs(args, target, options)
  return args
}

/** A refused or dead shared login makes ssh dial the host itself; the failing proxy stops that before any sign-in. */
function sharedLoginOnlyArgs(controlPath: string | null): string[] {
  return [
    '-F',
    '/dev/null',
    // ssh expands `%` tokens in -S.
    '-S',
    controlPath?.replaceAll('%', '%%') ?? 'none',
    '-T',
    '-o',
    'ControlMaster=no',
    '-o',
    'ProxyCommand=false',
    '--',
    'orca-shared-login'
  ]
}

/** Saved-target routing and login args, separate from Orca transport options. */
export function appendSshTargetDestinationArgs(
  args: string[],
  target: SshTarget,
  options?: Pick<SystemSshBuildArgsOptions, 'aliasClaimedByConfig' | 'gssapiOnly' | 'loopbackRoute'>
): void {
  const useConfigHost = shouldUseOpenSshConfigHost(target)
  const loopbackRoute = options?.loopbackRoute
  if (loopbackRoute) {
    // OpenSSH takes the first option value: override routing while retaining alias identity and known_hosts settings.
    args.push('-o', 'HostName=127.0.0.1')
    args.push('-o', `Port=${loopbackRoute.localPort}`)
    args.push('-o', 'ProxyCommand=none')
    args.push('-o', 'ProxyJump=none')
    args.push('-o', `HostKeyAlias=${loopbackRoute.hostKeyAlias}`)
  }

  // An unclaimed alias may inherit wildcard routing; restore its saved endpoint only on proven absence of a claiming block.
  if (useConfigHost && options?.aliasClaimedByConfig === false) {
    appendUnclaimedAliasEndpoint(args, target)
  }

  if (!useConfigHost && !loopbackRoute && target.hostPinned) {
    appendStoredHostname(args, target)
  }

  if (!useConfigHost && !loopbackRoute && (target.port !== 22 || target.portPinned)) {
    args.push('-p', String(target.port))
  }

  if (!useConfigHost && target.identityFile) {
    args.push(...targetIdentityFiles(target).flatMap((file) => ['-i', file]))
  } else if (!useConfigHost && target.identityFileNone) {
    args.push('-o', 'IdentityFile=none')
  }

  if (!useConfigHost && target.identityAgent) {
    const agent = target.identityAgent
    // OpenSSH before 8.7 does not unescape backslashes, so a Windows pipe path stays unquoted.
    const value = /^#|[\s"']/.test(agent) ? `"${agent.replace(/["\\]/g, '\\$&')}"` : agent
    args.push('-o', `IdentityAgent=${value}`)
  }

  if (!useConfigHost && target.identitiesOnly) {
    args.push('-o', 'IdentitiesOnly=yes')
  }

  if (!useConfigHost && target.gssapiAuthentication && !options?.gssapiOnly) {
    // Why: manual targets bypass ssh_config, so Kerberos auth must be
    // requested explicitly; config-backed hosts inherit it from their entry.
    args.push('-o', 'GSSAPIAuthentication=yes')
  }

  // Why: `-J` after `ProxyJump=none` is a fatal duplicate in OpenSSH, so the route skips both proxies.
  if (!useConfigHost && !loopbackRoute && target.jumpHost) {
    args.push('-J', target.jumpHost)
  }

  if (!useConfigHost && !loopbackRoute && target.proxyCommand) {
    args.push('-o', `ProxyCommand=${target.proxyCommand}`)
  }

  const host = target.configHost || target.host
  // Keep alias User authoritative, including fresh wildcard, Include and Match results.
  const userHost = useConfigHost ? host : target.username ? `${target.username}@${host}` : host
  args.push('--', userHost)
}

/** Forwards must own their listener and refusal stderr: a mux client exits while its master retains both. If standalone auth cannot repeat, managed tunnels use the master's exec bridge. */
export function buildForwardProcessSshArgs(
  target: SshTarget,
  options?: SystemSshBuildArgsOptions
): string[] {
  // Why no loopbackRoute: forwards outlive commands, and the route's own forward must take the real proxy.
  return buildSshArgs(target, {
    ...options,
    loopbackRoute: undefined,
    suppressOrcaControlMaster: true,
    disableControlMaster: true,
    // Why: a forward over a silently dropped link keeps accepting connections that never complete.
    keepAlive: true
  })
}

export function getOrcaControlSocketPath(
  target: SshTarget,
  options?: SystemSshBuildArgsOptions
): string | null {
  if (shouldDisableOrcaControlMaster(target, options)) {
    return null
  }
  return getControlSocketPath(target, options?.resolvedConfig, options?.gssapiOnly === true)
}

export function getSystemSshBuildArgsFromOperationOptions(
  options: SystemSshBuildArgsOptions | undefined
): SystemSshBuildArgsOptions | undefined {
  const buildArgsOptions: SystemSshBuildArgsOptions = {}
  if (options?.configFile !== undefined) {
    buildArgsOptions.configFile = options.configFile
  }
  if (options?.resolvedConfig !== undefined) {
    buildArgsOptions.resolvedConfig = options.resolvedConfig
  }
  if (options?.disableControlMaster === true) {
    buildArgsOptions.disableControlMaster = true
  }
  if (options?.suppressOrcaControlMaster === true) {
    buildArgsOptions.suppressOrcaControlMaster = true
  }
  if (options?.gssapiOnly === true) {
    buildArgsOptions.gssapiOnly = true
  }
  if (options?.nonInteractive === true) {
    buildArgsOptions.nonInteractive = true
  }
  if (options?.aliasClaimedByConfig === false) {
    buildArgsOptions.aliasClaimedByConfig = false
  }
  if (options?.loopbackRoute !== undefined) {
    buildArgsOptions.loopbackRoute = options.loopbackRoute
  }
  if (options?.sshPath !== undefined) {
    buildArgsOptions.sshPath = options.sshPath
  }
  if (options?.env !== undefined) {
    buildArgsOptions.env = options.env
  }
  return Object.keys(buildArgsOptions).length === 0 ? undefined : buildArgsOptions
}

export function hasPersistentUserConfiguredControlMaster(
  target: SshTarget,
  options?: SystemSshBuildArgsOptions
): boolean {
  if (
    options?.disableControlMaster === true ||
    target.systemSshConnectionReuse === false ||
    options?.gssapiOnly === true
  ) {
    return false
  }
  const controlMaster = options?.resolvedConfig?.controlMaster?.trim().toLowerCase()
  // Only ControlMaster=auto|autoask reuse an existing master; yes/ask spawn unmultiplexed one-shots when busy.
  return (
    (controlMaster === 'auto' || controlMaster === 'autoask') &&
    hasEnabledControlPath(options?.resolvedConfig?.controlPath) &&
    hasEnabledControlPersist(options?.resolvedConfig?.controlPersist)
  )
}

function shouldDisableOrcaControlMaster(
  target: SshTarget,
  options?: SystemSshBuildArgsOptions
): boolean {
  // Unresolved aliases may route through mutable ssh_config; never pool them on a guessed endpoint.
  const unresolvedConfigBackedTarget =
    isOpenSshConfigBackedTarget(target) && options?.resolvedConfig == null
  return (
    options?.disableControlMaster === true ||
    options?.suppressOrcaControlMaster === true ||
    target.systemSshConnectionReuse === false ||
    unresolvedConfigBackedTarget ||
    (hasUserConfiguredControlMaster(options?.resolvedConfig) && options?.gssapiOnly !== true)
  )
}

function hasUserConfiguredControlMaster(
  resolvedConfig: SystemSshResolvedConfig | null | undefined
): boolean {
  if (!resolvedConfig) {
    return false
  }
  // ControlPersist/ControlPath reuse existing masters; Orca also needs ControlMaster enabled to create one.
  return (
    hasEnabledControlMaster(resolvedConfig.controlMaster) &&
    hasEnabledControlPath(resolvedConfig.controlPath)
  )
}

function hasEnabledControlMaster(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase()
  return (
    normalized != null &&
    normalized !== '' &&
    normalized !== '0' &&
    normalized !== 'no' &&
    normalized !== 'false'
  )
}

function hasEnabledControlPath(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase()
  return normalized != null && normalized !== '' && normalized !== 'none'
}

function hasEnabledControlPersist(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase()
  return (
    normalized != null &&
    normalized !== '' &&
    normalized !== 'no' &&
    normalized !== 'false' &&
    !/^0+[smhdw]?$/.test(normalized)
  )
}

function appendStoredHostname(args: string[], target: SshTarget): void {
  const storedHost = target.host.trim()
  if (!storedHost || !target.configHost || storedHost === target.configHost) {
    return
  }
  // ssh percent-expands Hostname: an IPv6 zone's % is literal, but keep %h/%% that older imports stored unexpanded.
  const hostname = storedHost.includes(':')
    ? storedHost.replaceAll('%', '%%')
    : storedHost.replace(/%[h%]?/g, (token) => (token === '%' ? '%%' : token))
  args.push('-o', `Hostname=${hostname}`)
}

/** Restore only Hostname/Port/User; matching still uses the original alias, preserving wildcard proxies and identities. */
function appendUnclaimedAliasEndpoint(args: string[], target: SshTarget): void {
  appendStoredHostname(args, target)
  if (target.port && target.port !== 22) {
    args.push('-p', String(target.port))
  }
  if (target.username) {
    args.push('-l', target.username)
  }
}

function shouldUseOpenSshConfigHost(target: SshTarget): boolean {
  if (!target.configHost) {
    return false
  }
  return isOpenSshConfigBackedTarget(target)
}

/** The saved keys in order. An older Orca can edit identityFile alone, so a list it no longer heads is stale. */
export function targetIdentityFiles(
  target: Pick<SshTarget, 'identityFile' | 'identityFiles'>
): string[] {
  if (!target.identityFile) {
    return []
  }
  return target.identityFiles?.[0] === target.identityFile
    ? target.identityFiles
    : [target.identityFile]
}

export function isOpenSshConfigBackedTarget(
  target: Pick<SshTarget, 'source' | 'configHost' | 'host'>
): boolean {
  if (target.source === 'ssh-config') {
    return true
  }
  if (target.source === 'manual') {
    return false
  }
  // Legacy aliases differ from host; manual configHost=host still needs explicit port/identity args.
  return Boolean(target.configHost && target.configHost !== target.host)
}

/** The username `ssh -G` must be given; a config-backed host takes it from its config entry. */
export function explicitSshUsername(target: SshTarget): string | undefined {
  return isOpenSshConfigBackedTarget(target) ? undefined : target.username
}

function isForwardPort(value: string): boolean {
  return /^[1-9]\d{0,4}$/.test(value) && Number(value) <= 65535
}

// Mirror buildForwardProcessSshArgs and the -D/-L process builders. Ambiguous words stay untouched.
export function standaloneForwardPort(args: readonly string[]): number | null {
  let index = 0
  function take(...words: string[]): boolean {
    if (!words.every((word, offset) => args[index + offset] === word)) {
      return false
    }
    index += words.length
    return true
  }
  function value(prefix = ''): boolean {
    const word = args[index]
    if (!word?.startsWith(prefix) || !/^[^-\s]\S*$/.test(word.slice(prefix.length))) {
      return false
    }
    index++
    return true
  }

  if (take('-F') && !value()) {
    return null
  }
  const batch = take('-o', 'BatchMode=yes')
  if (!batch && !take('-o', 'BatchMode=no')) {
    return null
  }
  take('-o', 'SecurityKeyProvider=none')
  take('-o', 'LogLevel=INFO')
  const gssapi =
    batch &&
    take('-o', 'GSSAPIAuthentication=yes', '-o', 'PreferredAuthentications=gssapi-with-mic')
  if (!take('-T')) {
    return null
  }
  take('-o', 'RemoteCommand=none')
  if (!take('-S', 'none', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3')) {
    return null
  }

  if (args[index] === '-o' && args[index + 1]?.startsWith('Hostname=')) {
    index++
    if (!value('Hostname=')) {
      return null
    }
  }
  if (take('-p') && !isForwardPort(args[index++] ?? '')) {
    return null
  }
  if (take('-l')) {
    if (!value()) {
      return null
    }
  } else {
    if (!take('-o', 'IdentityFile=none')) {
      while (take('-i')) {
        if (!value()) {
          return null
        }
      }
    }
    if (args[index] === '-o' && args[index + 1]?.startsWith('IdentityAgent=')) {
      index++
      if (!value('IdentityAgent=')) {
        return null
      }
    }
    take('-o', 'IdentitiesOnly=yes')
    if (!gssapi) {
      take('-o', 'GSSAPIAuthentication=yes')
    }
    if (take('-J') && !value()) {
      return null
    }
    if (take('-o') && !value('ProxyCommand=')) {
      return null
    }
  }

  if (!take('-N', '-o', 'ExitOnForwardFailure=no')) {
    return null
  }
  const dynamic = take('-D')
  if (dynamic ? !batch : !take('-L')) {
    return null
  }
  const spec = args[index++] ?? ''
  const match = dynamic
    ? /^127\.0\.0\.1:(\d+)$/.exec(spec)
    : /^127\.0\.0\.1:(\d+):(?:[^:\s]+|\[[^\]\s]+\]):(\d+)$/.exec(spec)
  if (!match || !isForwardPort(match[1]) || (!dynamic && !isForwardPort(match[2]))) {
    return null
  }
  return take('--') && value() && index === args.length ? Number(match[1]) : null
}
