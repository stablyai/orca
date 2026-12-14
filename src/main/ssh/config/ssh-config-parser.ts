import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import {
  expandSshConfigIncludes,
  SSH_INCLUDE_SCOPE_END,
  SSH_INCLUDE_SCOPE_START
} from './ssh-config-include-expander'
import { resolveSshConfigHomePath } from './ssh-config-path-expansion'
import { parseSshConfigDirective, splitOpenSshArguments } from './ssh-config-arguments'
import { sshHostGlobRegExp } from './ssh-host-glob'

export type SshConfigHost = {
  host: string
  hostname?: string
  port?: number
  user?: string
  identityFile?: string
  identityFileNone?: boolean
  identityAgent?: string
  identitiesOnly?: boolean
  gssapiAuthentication?: boolean
  proxyCommand?: string
  proxyUseFdpass?: boolean
  proxyJump?: string
}

/** Parse concrete OpenSSH Host aliases, including multi-pattern blocks; exclude wildcard-only targets. */
export function parseSshConfig(content: string): SshConfigHost[] {
  // Why: OpenSSH applies every matching Host block, so a repeated alias keeps filling its first entry.
  const hostsByAlias = new Map<string, SshConfigHost>()
  const directives = content.split('\n').flatMap((rawLine) => {
    const directive = parseSshConfigDirective(rawLine)
    return directive ? [directive] : []
  })
  // Why: wildcard blocks and top-level lines can precede the aliases they apply to, so register every alias first.
  for (const { key, rawValue } of directives) {
    if (key === 'host') {
      for (const alias of concreteHostAliases(splitHostPatterns(rawValue))) {
        if (!hostsByAlias.has(alias)) {
          hostsByAlias.set(alias, { host: alias })
        }
      }
    }
  }
  // Why: lines before the first Host apply to every host.
  let current: SshConfigHost[] = [...hostsByAlias.values()]
  // Why: a wildcard block in an included file applies only where the block holding its Include does.
  const includeScopes: ((alias: string) => boolean)[] = []

  for (const { key, rawValue } of directives) {
    if (key === SSH_INCLUDE_SCOPE_START) {
      const block = parseSshConfigDirective(rawValue)
      includeScopes.push(
        block?.key === 'host' ? hostBlockMatcher(splitHostPatterns(block.rawValue)) : () => false
      )
      continue
    }
    if (key === SSH_INCLUDE_SCOPE_END) {
      includeScopes.pop()
      continue
    }

    if (key === 'host') {
      const patterns = splitHostPatterns(rawValue)
      // Why: `Host *` and `Host *.corp` are not targets, but their settings reach every alias they match.
      if (patterns.some((pattern) => !pattern.startsWith('!') && /[*?]/.test(pattern))) {
        const matches = hostBlockMatcher(patterns)
        current = [...hostsByAlias.values()].filter(
          (entry) => matches(entry.host) && includeScopes.every((inScope) => inScope(entry.host))
        )
      } else {
        current = concreteHostAliases(patterns).flatMap((alias) => hostsByAlias.get(alias) ?? [])
      }
      continue
    }

    if (key === 'match') {
      current = []
      continue
    }

    if (current.length === 0) {
      continue
    }

    const value = parseScalarConfigValue(rawValue)

    // Why: OpenSSH uses the first obtained value for single-valued parameters.
    switch (key) {
      case 'hostname':
        for (const host of current) {
          host.hostname ??= expandHostNameTokens(value, host.host)
        }
        break
      case 'port':
        for (const host of current) {
          host.port ??= Number.parseInt(value, 10) || 22
        }
        break
      case 'user':
        for (const host of current) {
          host.user ??= value
        }
        break
      case 'identityfile':
        if (value) {
          if (value.toLowerCase() === 'none') {
            for (const host of current) {
              if (!host.identityFile) {
                host.identityFileNone = true
              }
            }
          } else {
            const resolvedPath = resolveSshConfigHomePath(value)
            for (const host of current) {
              host.identityFile ??= resolvedPath
              delete host.identityFileNone
            }
          }
        }
        break
      case 'identityagent':
        for (const host of current) {
          host.identityAgent ??= resolveSshConfigHomePath(value)
        }
        break
      case 'identitiesonly':
        for (const host of current) {
          host.identitiesOnly ??= isSshConfigFlagOn(value)
        }
        break
      case 'gssapiauthentication':
        for (const host of current) {
          host.gssapiAuthentication ??= isSshConfigFlagOn(value)
        }
        break
      // Why: ssh keeps only the first of ProxyJump/ProxyCommand across matching blocks; a ProxyJump host sets proxy_command to none.
      case 'proxycommand':
        for (const host of current) {
          if (!activeSshConfigProxy(host.proxyJump)) {
            // ProxyCommand is a shell snippet; preserve its quotes and # characters.
            host.proxyCommand ??= rawValue.trim()
          }
        }
        break
      case 'proxyusefdpass':
        for (const host of current) {
          host.proxyUseFdpass ??= isSshConfigFlagOn(value)
        }
        break
      case 'proxyjump':
        for (const host of current) {
          if (host.proxyCommand === undefined) {
            host.proxyJump ??= value
          }
        }
        break
    }
  }

  return [...hostsByAlias.values()]
}

/** Keep raw patterns and Match presence for alias claims; import parsing intentionally drops routes that cannot become concrete targets. */
export type SshConfigAliasClaims = {
  hostPatternGroups: string[][]
  hasMatchBlock: boolean
}

export function parseSshConfigAliasClaims(content: string): SshConfigAliasClaims {
  const hostPatternGroups: string[][] = []
  let hasMatchBlock = false

  for (const rawLine of content.split('\n')) {
    const directive = parseSshConfigDirective(rawLine)
    if (!directive) {
      continue
    }
    if (directive.key === 'host') {
      const patterns = splitHostPatterns(directive.rawValue)
      if (patterns.length > 0) {
        hostPatternGroups.push(patterns)
      }
      continue
    }
    if (directive.key === 'match') {
      hasMatchBlock = true
    }
  }

  return { hostPatternGroups, hasMatchBlock }
}

// Why: OpenSSH skips the whole block for an alias that matches any negated pattern, case-sensitively.
function negatedPatternMatcher(patterns: string[]): (alias: string) => boolean {
  const negated = patterns
    .filter((pattern) => pattern.startsWith('!'))
    .map((pattern) => sshHostGlobRegExp(pattern.slice(1)))
  return (alias) => negated.some((matcher) => matcher.test(alias))
}

function hostBlockMatcher(patterns: string[]): (alias: string) => boolean {
  const positive = patterns.filter((pattern) => !pattern.startsWith('!')).map(sshHostGlobRegExp)
  const isNegated = negatedPatternMatcher(patterns)
  return (alias) => positive.some((matcher) => matcher.test(alias)) && !isNegated(alias)
}

function concreteHostAliases(patterns: string[]): string[] {
  const isNegated = negatedPatternMatcher(patterns)
  return patterns.filter(
    (pattern) => !pattern.startsWith('!') && !/[*?]/.test(pattern) && !isNegated(pattern)
  )
}

// ssh_config(5): HostName accepts only %% and %h (the alias given to ssh, which ssh lowercases); ssh rejects any other token.
function expandHostNameTokens(value: string, alias: string): string {
  const lowercaseAlias = alias.toLowerCase()
  return value.replace(/%([%h])/g, (_, token: string) => (token === '%' ? '%' : lowercaseAlias))
}

function isSshConfigFlagOn(value: string): boolean {
  return /^(?:yes|true)$/i.test(value)
}

function parseScalarConfigValue(input: string): string {
  // OpenSSH scalar values discard wrapping quotes and inline comments.
  return splitOpenSshArguments(input)[0] ?? ''
}

function splitHostPatterns(input: string): string[] {
  return splitOpenSshArguments(input)
}

/** Read and parse the user's ~/.ssh/config file. Returns empty array if not found. */
export function loadUserSshConfig(): SshConfigHost[] {
  return loadUserSshConfigWithText().hosts
}

/** The parsed hosts plus the Include-expanded text, which fingerprints the config for `ssh -G` caching. */
export function loadUserSshConfigWithText(): { hosts: SshConfigHost[]; text: string } {
  const configPath = join(homedir(), '.ssh', 'config')
  if (!existsSync(configPath)) {
    return { hosts: [], text: '' }
  }

  try {
    const text = expandSshConfigIncludes(configPath)
    return { hosts: parseSshConfig(text), text }
  } catch {
    console.warn(`[ssh] Failed to read SSH config at ${configPath}`)
    return { hosts: [], text: '' }
  }
}

/** Convert parsed SSH config hosts into SshTarget objects for import. */
export function sshConfigHostsToTargets(
  hosts: SshConfigHost[],
  existingTargetHosts: Set<string>
): SshTarget[] {
  const targets: SshTarget[] = []
  const seenLabels = new Set(existingTargetHosts)

  for (const entry of hosts) {
    const effectiveHost = entry.hostname || entry.host
    const label = entry.host

    if (seenLabels.has(label)) {
      continue
    }
    seenLabels.add(label)

    targets.push({
      id: `ssh-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      label,
      configHost: entry.host,
      host: effectiveHost,
      port: entry.port ?? 22,
      username: entry.user ?? '',
      identityFile: entry.identityFile,
      identityFileNone: entry.identityFileNone,
      identityAgent: entry.identityAgent,
      identitiesOnly: entry.identitiesOnly,
      gssapiAuthentication: entry.gssapiAuthentication,
      proxyCommand: activeSshConfigProxy(entry.proxyCommand),
      jumpHost: activeSshConfigProxy(entry.proxyJump)
    })
  }

  return targets
}

// OpenSSH treats `none` (any case) as no proxy. Filtered at conversion, not parse, so a stored `none` still
// blocks later values (first value wins).
export function activeSshConfigProxy(value: string | undefined): string | undefined {
  return value && /^none$/i.test(value) ? undefined : value
}
