import { randomUUID } from 'node:crypto'
import { unlink } from 'node:fs/promises'
import { splitOpenSshArguments } from '../config/ssh-config-arguments'
import type { CurrentSshTrust, SystemSshHostKeyPolicy } from '../host-keys/system-ssh-host-key-pin'
import type { SystemSshBuildArgsOptions } from './system-ssh-args'

export function appendSshHostKeyArgs(
  args: string[],
  policy: SystemSshHostKeyPolicy,
  options: SystemSshBuildArgsOptions
): void {
  appendHostKeyPolicyArgs(args, policy, options.currentKnownHosts)
  if (options.probeObservation === 'diagnostics') {
    args.push('-o', 'LogLevel=DEBUG1')
  }
  appendHostKeyProvider(args, policy, options)
}

export function forwardedAgentOption(agent: string, legacy = false): string {
  const path = agent.replaceAll('%', '%%')
  if (legacy) {
    return `IdentityAgent="${path}"`
  }
  return `IdentityAgent="${path.replace(/["\\]/g, '\\$&')}"`
}

function appendHostKeyProvider(
  args: string[],
  policy: SystemSshHostKeyPolicy,
  options: SystemSshBuildArgsOptions
): void {
  const { currentKnownHosts: current, probeObservation: observation, resolvedConfig } = options
  const provider = policy.knownHostsCommand
  if (!provider && policy.supportsKnownHostsCommand === false) {
    return
  }
  const implicit =
    policy.supportsKnownHostsCommand &&
    resolvedConfig &&
    !resolvedConfig.hostKeyAlias &&
    !options.loopbackRoute
  let command = ''
  let restricted = false
  if (provider) {
    command = provider
    restricted =
      policy.strict || Boolean(current && !current.includeSessionFile && !current.useNativeProvider)
  } else if (observation && observation !== 'diagnostics' && !current && !policy.strict) {
    // Observe the target handshake without supplying any host keys.
    const capture = 'if test "$1" = HOSTNAME; then echo "$2" > "$3" || :; fi'
    command = `/bin/sh -c '${capture}' orca %I %f ${quoteResolvedTokenPath(observation.file)}`
  }
  // Keep the native port, certificate and revocation passes. Setting an
  // explicit HostKeyAlias here would disable the bare-host lookup.
  if (implicit || restricted) {
    command = checkedProvider(command, restricted, Boolean(implicit), options.lookupReceipt?.path)
  }
  args.push('-o', `KnownHostsCommand=${command || 'none'}`)
}

function appendHostKeyPolicyArgs(
  args: string[],
  policy: SystemSshHostKeyPolicy,
  current?: CurrentSshTrust
): void {
  args.push('-o', `ForwardAgent=${policy.forwardAgent ? 'yes' : 'no'}`)
  if (policy.forwardAgent) {
    // A later IdentityAgent or SSH_AUTH_SOCK change must not select a different agent.
    args.push('-o', forwardedAgentOption(policy.forwardAgent, policy.legacyAgentPath))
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
function runProvider(restricted: boolean): string {
  return [
    'const [program, ...args] = process.argv.slice(1)',
    'const child = require("node:child_process").spawn(program, args, { stdio: ["ignore", "pipe", "inherit"], windowsHide: true })',
    restricted
      ? 'require("node:readline").createInterface({ input: child.stdout }).on("line", line => { if (/^[ \\t]*@revoked[ \\t]/.test(line)) console.log(line) })'
      : 'child.stdout.pipe(process.stdout)',
    'child.on("error", () => { process.exitCode = 1 })',
    'child.on("close", code => { if (code !== 0) process.exitCode = 1 })'
  ].join('; ')
}

// OpenSSH expands these tokens in the child after its last configuration
// pass. A bare name identical to %n may also be a newly configured alias.
// Only that ambiguous case needs a per-launch receipt from the port lookup.
const CHECK_IMPLICIT_LOOKUP = [
  'const [reason, lookup, alias, original, host, port, receipt] = process.argv.splice(1, 7)',
  'if (alias !== original) process.exit(1)',
  'const primary = port === "22" ? host : "[" + host + "]:" + port',
  'const bare = reason === "HOSTNAME" && port !== "22" && lookup === host',
  'if (reason !== "ADDRESS" && lookup !== primary && !bare) process.exit(1)',
  'if (reason === "HOSTNAME" && port !== "22" && original === host) {',
  '  const fs = require("node:fs")',
  '  if (bare && receipt === "-") process.exit(1)',
  '  try { if (bare) fs.unlinkSync(receipt); else if (receipt !== "-") fs.writeFileSync(receipt, "", {mode: 0o600, flag: "wx"}) } catch { process.exit(1) }',
  '}'
].join('; ')

export function createSshLookupReceipt(prefix: string) {
  const path = `${prefix}.${randomUUID()}`
  return {
    path,
    // No file is created on a reused login, and a bare pass consumes it itself.
    dispose: () => unlink(path).catch(() => undefined)
  }
}

function checkedProvider(
  command: string,
  restricted: boolean,
  implicit: boolean,
  file?: string
): string {
  const [program] = splitOpenSshArguments(command)
  // OpenSSH never expands the original executable. Moving a token-bearing
  // executable into an argument could change which program would run.
  if (command && (!program || /[%$]/.test(program) || /[\r\n\0]/.test(command))) {
    throw new Error(
      'Host key verification failed: cannot preserve the configured host key command.'
    )
  }
  const receipt = file && !/[\r\n]|\$\{/.test(file) ? quoteResolvedTokenPath(file) : '-'
  const script = [implicit ? CHECK_IMPLICIT_LOOKUP : '', command ? runProvider(restricted) : '']
    .filter(Boolean)
    .join('; ')
  const tokens = implicit ? `%I %H %k %n %h %p ${receipt}` : ''
  return [quoteSshConfigPath(process.execPath), '-e', `'${script}'`, '--', tokens, command]
    .filter(Boolean)
    .join(' ')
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
