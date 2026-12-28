import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { CurrentSshTrust, SystemSshHostKeyPolicy } from '../host-keys/system-ssh-host-key-pin'
import type { SystemSshCredentialWait } from './system-ssh-askpass'
import { splitOpenSshArguments } from '../config/ssh-config-arguments'
import { getControlSocketPath, type SystemSshResolvedConfig } from './ssh-control-socket'
import { throwIfAborted } from './system-ssh-operation-lifecycle'

export type SystemSshBuildArgsOptions = {
  configFile?: string
  resolvedConfig?: SystemSshResolvedConfig | null
  disableControlMaster?: boolean
  suppressOrcaControlMaster?: boolean
  gssapiOnly?: boolean
  nonInteractive?: boolean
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
  /** Only for targets that would otherwise have gone through ssh2's host verifier. */
  hostKeyPolicy?: SystemSshHostKeyPolicy
  /** The policy-scoped Orca path selected at sign-in, never a user control socket. */
  loginSocket?: string
  /** Cancel direct forwarding children along with their command session. */
  sessionSignal?: AbortSignal
  createCredentialWait?: () => SystemSshCredentialWait
  /** Probe-only output, never a source of host-key grants. */
  probeObservation?: 'diagnostics' | { file: string }
  /** A fresh login must not use the session's earlier projection after trust has changed. */
  currentKnownHosts?: CurrentSshTrust
  /** Environment overrides merged onto process.env for interactive system SSH spawns (e.g. SSH_ASKPASS). */
  env?: NodeJS.ProcessEnv
}

export type SystemSshLoopbackRouteArgs = {
  localPort: number
  hostKeyAlias: string
}

/** BatchMode alone does not suppress security key prompts or a jump host's askpass. */
export function silentSystemSshLoginOptions(
  options: SystemSshBuildArgsOptions
): SystemSshBuildArgsOptions {
  return {
    ...options,
    nonInteractive: true,
    createCredentialWait: undefined,
    // The selected binary can be an older fallback. Only pass the option
    // when this client's effective configuration reports support.
    skipSecurityKeys:
      options.sshPath !== undefined && options.resolvedConfig?.supportsSecurityKeyProvider === true,
    env: {
      ...(options.env?.ELECTRON_RUN_AS_NODE && {
        ELECTRON_RUN_AS_NODE: options.env.ELECTRON_RUN_AS_NODE
      }),
      SSH_ASKPASS: '',
      SSH_ASKPASS_REQUIRE: 'force'
    }
  }
}

/** Only check actual logins. Config lookups and control socket queries do not authenticate. */
export async function refreshSystemSshTrust(
  options?: SystemSshBuildArgsOptions,
  signal?: AbortSignal
): Promise<SystemSshBuildArgsOptions | undefined> {
  try {
    const currentKnownHosts = await options?.hostKeyPolicy?.refreshTrust(signal)
    return currentKnownHosts ? { ...options, currentKnownHosts } : options
  } finally {
    // The caller can cancel one command without superseding the entire connection.
    throwIfAborted(signal)
  }
}

export function buildSshArgs(target: SshTarget, options?: SystemSshBuildArgsOptions): string[] {
  return buildSshArgsForSocket(target, options, getOrcaControlSocketPath(target, options))
}

export function disablesSshConnectionReuse(
  target: SshTarget,
  options?: SystemSshBuildArgsOptions
): boolean {
  return (
    options?.disableControlMaster === true ||
    options?.currentKnownHosts?.changed === true ||
    target.systemSshConnectionReuse === false
  )
}

/** Forwarding a stream must not search for a socket directory on the main thread. */
export function buildSshArgsForSocket(
  target: SshTarget,
  options: SystemSshBuildArgsOptions | undefined,
  controlPath: string | null
): string[] {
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
  if (options?.hostKeyPolicy) {
    // The previous ssh2 connection did not start the user's configured tunnels.
    // The actual process enforces this even if ssh_config changed after -G.
    args.push('-o', 'ForwardX11=no', '-o', 'Tunnel=no', '-o', 'ClearAllForwardings=yes')
    appendHostKeyPolicyArgs(args, options.hostKeyPolicy, options.currentKnownHosts)
    if (options.probeObservation === 'diagnostics') {
      args.push('-o', 'LogLevel=DEBUG1')
    }
    appendHostKeyProvider(
      args,
      options.hostKeyPolicy,
      options.currentKnownHosts,
      options.probeObservation
    )
  }
  args.push('-T')

  // Reuse one SSH connection across execs to avoid a fresh handshake per command.
  const forceDisableControlMaster =
    disablesSshConnectionReuse(target, options) ||
    (controlPath === null && (options?.gssapiOnly === true || options?.hostKeyPolicy !== undefined))
  if (forceDisableControlMaster) {
    // Mux forwards outlive their client; also honor the target opt-out over broad Host * multiplexing.
    args.push('-S', 'none')
  } else if (controlPath) {
    // Leave existing channels alone. Only unchanged trust may reuse this socket.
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

function appendHostKeyProvider(
  args: string[],
  policy: SystemSshHostKeyPolicy,
  current: CurrentSshTrust | undefined,
  observation: SystemSshBuildArgsOptions['probeObservation']
): void {
  const provider = policy.knownHostsCommand
  if (!provider && policy.supportsKnownHostsCommand === false) {
    return
  }
  if (provider) {
    const restricted =
      policy.strict || (current && !current.includeSessionFile && !current.useNativeProvider)
    args.push(
      '-o',
      restricted ? restrictKnownHostsCommand(provider) : `KnownHostsCommand=${provider}`
    )
  } else if (observation && observation !== 'diagnostics' && !current && !policy.strict) {
    // Observe the target handshake without supplying any host keys.
    const capture = 'if test "$1" = HOSTNAME; then echo "$2" > "$3" || :; fi'
    args.push(
      '-o',
      `KnownHostsCommand=/bin/sh -c '${capture}' orca %I %f ${quoteResolvedTokenPath(observation.file)}`
    )
  } else {
    // Do not let a later ssh_config edit grant trust without reconnecting.
    args.push('-o', 'KnownHostsCommand=none')
  }
}

function appendHostKeyPolicyArgs(
  args: string[],
  policy: SystemSshHostKeyPolicy,
  current?: CurrentSshTrust
): void {
  args.push('-o', `ForwardAgent=${policy.forwardAgent ? 'yes' : 'no'}`)
  if (policy.forwardAgent) {
    // A later IdentityAgent or SSH_AUTH_SOCK change must not select a different agent.
    appendIdentityAgent(args, policy.forwardAgent.replaceAll('%', '%%'))
  }
  const readOnly = current && !current.includeSessionFile
  if (readOnly || policy.strict) {
    // First contact is over for a pinned host, so a lax StrictHostKeyChecking must not accept a new key.
    args.push('-o', 'StrictHostKeyChecking=yes')
  } else {
    if (policy.acceptNew && policy.sessionFile) {
      args.push('-o', 'StrictHostKeyChecking=accept-new')
    } else if (policy.ask) {
      args.push('-o', 'StrictHostKeyChecking=ask')
    }
    // Askpass returns the exact SHA256 fingerprint the user confirmed.
    args.push('-o', 'FingerprintHash=sha256')
  }
  if (readOnly) {
    // Use only the current read-only sources and any still-applicable pins.
    args.push('-o', 'UserKnownHostsFile=none', '-o', 'UpdateHostKeys=no')
  } else if (policy.sessionFile || policy.ephemeral) {
    const { sessionFile, enrollment } = policy
    const files = [...(sessionFile ? [sessionFile] : []), ...(enrollment?.secondaryFiles ?? [])]
    args.push(
      '-o',
      `UserKnownHostsFile=${files.map(quoteResolvedTokenPath).join(' ') || 'none'}`,
      '-o',
      'UpdateHostKeys=no'
    )
  }
  const globalFiles = current?.files ?? policy.globalFiles
  if (globalFiles) {
    // OpenSSH may write to the user list, so the pin goes in the global one.
    args.push(
      '-o',
      `GlobalKnownHostsFile=${globalFiles.map(quoteSshConfigPath).join(' ') || 'none'}`
    )
  }
}

// OpenSSH still splits the provider arguments and expands its lookup tokens.
// Keep the program separate from the fixed filter. Neither the hostname nor
// any other argument is interpolated into script text or evaluated by a shell.
const REVOCATIONS_ONLY = [
  'const [program, ...args] = process.argv.slice(1)',
  'const child = require("node:child_process").spawn(program, args, { stdio: ["ignore", "pipe", "inherit"], windowsHide: true })',
  'const lines = require("node:readline").createInterface({ input: child.stdout })',
  'lines.on("line", line => { if (/^[ \\t]*@revoked[ \\t]/.test(line)) console.log(line) })',
  'child.on("error", () => { process.exitCode = 1 })',
  'child.on("close", code => { if (code !== 0) process.exitCode = 1 })'
].join('; ')

function restrictKnownHostsCommand(command: string): string {
  const [program] = splitOpenSshArguments(command)
  // OpenSSH never expands the original executable. Moving a token-bearing
  // executable into an argument could change which program would run.
  if (!program || /[%$]/.test(program) || /[\r\n\0]/.test(command)) {
    throw new Error(
      'Host key verification failed: cannot preserve the configured host key command.'
    )
  }
  return `KnownHostsCommand=${quoteSshConfigPath(process.execPath)} -e '${REVOCATIONS_ONLY}' -- ${command}`
}

// UserKnownHostsFile and KnownHostsCommand arguments expand tokens even
// inside quotes. GlobalKnownHostsFile consumes the literal path instead.
function quoteResolvedTokenPath(path: string): string {
  return quoteSshConfigPath(path.replaceAll('%', '%%'))
}

function quoteSshConfigPath(path: string): string {
  const portable = process.platform === 'win32' ? path.replaceAll('\\', '/') : path
  return `"${portable.replace(/["\\]/g, '\\$&')}"`
}

type SshDestinationOptions = Pick<
  SystemSshBuildArgsOptions,
  'aliasClaimedByConfig' | 'gssapiOnly' | 'loopbackRoute' | 'hostKeyPolicy' | 'resolvedConfig'
>

// Keep the alias for identity and proxy settings. Only a reconnect may
// adopt another endpoint or account after a config change.
function appendAdmittedLogin(
  args: string[],
  target: SshTarget,
  options?: SshDestinationOptions
): boolean {
  if (!options?.hostKeyPolicy || (!options.resolvedConfig && !shouldUseOpenSshConfigHost(target))) {
    return false
  }
  const admitted = options.resolvedConfig
  const user =
    admitted?.user ||
    explicitSshUsername(target) ||
    (options.aliasClaimedByConfig === false && target.username)
  if (
    !user ||
    !admitted?.hostname ||
    !Number.isInteger(admitted.port) ||
    admitted.port < 1 ||
    admitted.port > 65535
  ) {
    throw new Error('Cannot confirm the SSH login account and endpoint. Reconnect to the host.')
  }
  args.push('-o', `CanonicalizeHostname=${admitted.canonicalizeHostname ?? 'no'}`)
  if (admitted.canonicalizeHostname) {
    // Retain the Match canonical pass, without rewriting the admitted name again.
    args.push(
      '-o',
      'CanonicalDomains=none',
      '-o',
      'CanonicalizePermittedCNAMEs=none',
      '-o',
      'CanonicalizeFallbackLocal=yes'
    )
  }
  args.push('-o', `Hostname=${admitted.hostname.replaceAll('%', '%%')}`)
  if (admitted.hostKeyAlias && !options.loopbackRoute) {
    const alias = admitted.hostKeyAlias.replace(/["\\]/g, '\\$&')
    args.push('-o', `HostKeyAlias="${alias}"`)
  }
  args.push('-p', String(admitted.port), '-l', user)
  return true
}

function appendIdentityAgent(args: string[], agent: string): void {
  // OpenSSH before 8.7 does not unescape backslashes, so a Windows pipe path stays unquoted.
  const value = /^#|[\s"']/.test(agent) ? `"${agent.replace(/["\\]/g, '\\$&')}"` : agent
  args.push('-o', `IdentityAgent=${value}`)
}

/** Saved-target routing and login args, separate from Orca transport options. */
export function appendSshTargetDestinationArgs(
  args: string[],
  target: SshTarget,
  options?: SshDestinationOptions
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

  const admitted = appendAdmittedLogin(args, target, options)
  if (!admitted && useConfigHost && options?.aliasClaimedByConfig === false) {
    // An unclaimed alias can inherit wildcard routing. Restore only a proven unclaimed endpoint.
    appendUnclaimedAliasEndpoint(args, target)
  }

  if (!admitted && !useConfigHost && !loopbackRoute && target.hostPinned) {
    appendStoredHostname(args, target)
  }

  if (!admitted && !useConfigHost && !loopbackRoute && (target.port !== 22 || target.portPinned)) {
    args.push('-p', String(target.port))
  }

  if (!useConfigHost && target.identityFile) {
    args.push(...targetIdentityFiles(target).flatMap((file) => ['-i', file]))
  } else if (!useConfigHost && target.identityFileNone) {
    args.push('-o', 'IdentityFile=none')
  }

  if (!useConfigHost && target.identityAgent && !options?.hostKeyPolicy?.forwardAgent) {
    appendIdentityAgent(args, target.identityAgent)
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
  const userHost =
    useConfigHost || admitted ? host : target.username ? `${target.username}@${host}` : host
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
  return getControlSocketPath(
    target,
    options?.resolvedConfig,
    options?.gssapiOnly === true,
    options?.hostKeyPolicy
  )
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
  if (options?.hostKeyPolicy !== undefined) {
    buildArgsOptions.hostKeyPolicy = options.hostKeyPolicy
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
    options?.gssapiOnly === true ||
    options?.hostKeyPolicy !== undefined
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
    (hasUserConfiguredControlMaster(options?.resolvedConfig) &&
      options?.gssapiOnly !== true &&
      !options?.hostKeyPolicy)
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
