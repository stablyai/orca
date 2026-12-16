import type { InheritedSshConfigFields } from '../../../shared/remote-runtime/ssh/ssh-target-source'
import { resolveSshConfigHomePath } from './ssh-config-path-expansion'

export type SshConfigHost = InheritedSshConfigFields & {
  host: string
  hostname?: string
  port?: number | string
  user?: string
  identityFile?: string
  identityFileNone?: boolean
  identityAgent?: string
  identitiesOnly?: boolean
  gssapiAuthentication?: boolean
  proxyCommand?: string
  proxyUseFdpass?: boolean
  proxyJump?: string
  fallbackRestrictions?: {
    identityFileNone?: true
    identitiesOnly?: true
    gssapiAuthentication?: false
  }
}

const AUTH_KEYS = new Set([
  'identityfile',
  'identityagent',
  'identitiesonly',
  'gssapiauthentication',
  'proxycommand',
  'proxyjump'
])

/** The keys an imported target stores; other lines are skipped. */
export const SSH_CONFIG_HOST_KEYS: ReadonlySet<string> = new Set([
  'hostname',
  'port',
  'user',
  'proxyusefdpass',
  ...AUTH_KEYS
])

export function applySshConfigValue(
  key: string,
  value: string,
  rawValue: string,
  targets: readonly SshConfigHost[],
  inherited = false
): void {
  if (targets.length === 0) {
    return
  }
  // Why: OpenSSH uses the first obtained value for single-valued parameters.
  switch (key) {
    case 'hostname':
      for (const host of targets) {
        host.hostname ??= expandHostNameTokens(value, host.host)
      }
      break
    case 'port': {
      const numeric = /^\d+$/.test(value) ? Number(value) : Number.NaN
      const port = numeric > 0 && numeric <= 65535 ? numeric : value
      for (const host of targets) {
        host.port ??= port
      }
      break
    }
    case 'user':
      for (const host of targets) {
        host.user ??= value
      }
      break
    case 'identityfile':
      if (value.toLowerCase() === 'none') {
        for (const host of targets) {
          host.identityFileNone = true
        }
      } else {
        const resolvedPath = resolveSshConfigHomePath(value)
        for (const host of targets) {
          host.identityFile ??= resolvedPath
        }
      }
      break
    case 'identityagent': {
      const resolvedPath = resolveSshConfigHomePath(value)
      for (const host of targets) {
        if (host.identityAgent === undefined && inherited) {
          host.inheritedIdentityAgent = true
        }
        host.identityAgent ??= resolvedPath
      }
      break
    }
    case 'identitiesonly':
      for (const host of targets) {
        host.identitiesOnly ??= isSshConfigFlagOn(value)
      }
      break
    case 'gssapiauthentication':
      for (const host of targets) {
        host.gssapiAuthentication ??= isSshConfigFlagOn(value)
      }
      break
    // Why: ssh keeps only the first of ProxyJump/ProxyCommand across matching blocks; a ProxyJump host sets proxy_command to none.
    case 'proxycommand':
      for (const host of targets) {
        if (host.proxyCommand === undefined && !activeSshConfigProxy(host.proxyJump)) {
          if (inherited && activeSshConfigProxy(rawValue.trim())) {
            host.inheritedProxy = true
          }
          // ProxyCommand is a shell snippet; preserve its quotes and # characters.
          host.proxyCommand = rawValue.trim()
        }
      }
      break
    case 'proxyusefdpass':
      for (const host of targets) {
        host.proxyUseFdpass ??= isSshConfigFlagOn(value)
      }
      break
    case 'proxyjump':
      for (const host of targets) {
        if (host.proxyCommand === undefined && host.proxyJump === undefined) {
          if (inherited && activeSshConfigProxy(value)) {
            host.inheritedProxy = true
          }
          host.proxyJump = value
        }
      }
      break
  }
}

// ssh_config(5): HostName accepts only %% and %h (the alias given to ssh, which ssh lowercases); ssh rejects any other token.
function expandHostNameTokens(value: string, alias: string): string {
  if (!value.includes('%')) {
    return value
  }
  const lowercaseAlias = alias.replace(/[A-Z]+/g, (letters) => letters.toLowerCase())
  return value.replace(/%([%h])/g, (_, token: string) => (token === '%' ? '%' : lowercaseAlias))
}

function isSshConfigFlagOn(value: string): boolean {
  return /^(?:yes|true)$/i.test(value)
}

// OpenSSH treats `none` (any case) as no proxy. Filtered at conversion, not parse, so a stored `none` still
// blocks later values (first value wins).
export function activeSshConfigProxy(value: string | undefined): string | undefined {
  return value && /^none$/i.test(value) ? undefined : value
}

/** Keep literal restrictions for unresolved connections without changing the live config projection. */
export function createLiteralSshAuth() {
  const named = new Map<SshConfigHost, SshConfigHost>()
  function forHost(host: SshConfigHost): SshConfigHost {
    const previous = named.get(host)
    if (previous) {
      return previous
    }
    const current = { host: host.host }
    named.set(host, current)
    return current
  }
  return {
    record(key: string, value: string, rawValue: string, targets: SshConfigHost[]) {
      if (targets.length > 0 && AUTH_KEYS.has(key)) {
        applySshConfigValue(key, value, rawValue, targets.map(forHost))
      }
    },
    preserve(host: SshConfigHost) {
      const literal = named.get(host)
      if (!literal) {
        return
      }
      if (host.inheritedIdentityAgent && literal.identityAgent !== undefined) {
        host.fallbackIdentityAgent = literal.identityAgent
      }
      const restrictions: NonNullable<SshConfigHost['fallbackRestrictions']> = {}
      if (literal.identityFileNone && !literal.identityFile && !host.identityFileNone) {
        restrictions.identityFileNone = true
      }
      if (literal.identitiesOnly && !host.identitiesOnly) {
        restrictions.identitiesOnly = true
      }
      if (literal.gssapiAuthentication === false && host.gssapiAuthentication) {
        restrictions.gssapiAuthentication = false
      }
      if (Object.keys(restrictions).length > 0) {
        host.fallbackRestrictions = restrictions
      }
      if (
        (activeSshConfigProxy(literal.proxyCommand) || activeSshConfigProxy(literal.proxyJump)) &&
        !activeSshConfigProxy(host.proxyCommand) &&
        !activeSshConfigProxy(host.proxyJump)
      ) {
        host.inheritedProxy = true
      }
    }
  }
}
