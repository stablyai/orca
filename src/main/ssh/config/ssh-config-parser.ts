import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { expandSshConfigIncludes } from './ssh-config-include-expander'
import { resolveSshConfigHomePath } from './ssh-config-path-expansion'
import { parseSshConfigDirective, splitOpenSshArguments } from './ssh-config-arguments'
import { matchesSshHostGlob } from './ssh-host-glob'

export type SshConfigHost = {
  host: string
  hostname?: string
  port?: number
  user?: string
  identityFile?: string
  identityFiles?: string[]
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
  let current: SshConfigHost[] = []

  for (const rawLine of content.split('\n')) {
    const directive = parseSshConfigDirective(rawLine)
    if (!directive) {
      continue
    }

    const { key, rawValue } = directive

    if (key === 'host') {
      const aliases = concreteHostAliases(rawValue)
      if (aliases.length === 0) {
        current = []
        continue
      }

      current = aliases.map((alias) => {
        let entry = hostsByAlias.get(alias)
        if (!entry) {
          entry = { host: alias }
          hostsByAlias.set(alias, entry)
        }
        return entry
      })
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
        addIdentityFile(current, value)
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

/** The aliases a Host line names outright: no wildcards, and none that a negated pattern excludes. */
function concreteHostAliases(rawValue: string): string[] {
  const patterns = splitHostPatterns(rawValue)
  const negatedPatterns = patterns
    .filter((pattern) => pattern.startsWith('!'))
    .map((pattern) => pattern.slice(1))
  const negatedAliases = new Set(negatedPatterns)
  const negatedGlobs = negatedPatterns.filter(isHostGlob)
  // Why: OpenSSH skips the whole block for an alias that matches any negated pattern, case-sensitively.
  return patterns.filter(
    (pattern) =>
      !pattern.startsWith('!') &&
      !isHostGlob(pattern) &&
      !negatedAliases.has(pattern) &&
      !negatedGlobs.some((negated) => matchesSshHostGlob(negated, pattern))
  )
}

/** IdentityFile adds up across lines, unlike other options; `none` counts only while no file is named. */
function addIdentityFile(hosts: SshConfigHost[], value: string): void {
  if (!value) {
    return
  }
  if (value.toLowerCase() === 'none') {
    for (const host of hosts) {
      if (!host.identityFile) {
        host.identityFileNone = true
      }
    }
    return
  }
  const resolvedPath = resolveSshConfigHomePath(value)
  for (const host of hosts) {
    host.identityFile ??= resolvedPath
    if (host.identityFile !== resolvedPath && !host.identityFiles?.includes(resolvedPath)) {
      host.identityFiles ??= [host.identityFile]
      host.identityFiles.push(resolvedPath)
    }
    delete host.identityFileNone
  }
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

function isHostGlob(pattern: string): boolean {
  return pattern.includes('*') || pattern.includes('?')
}

/** Read and parse the user's ~/.ssh/config file. Returns empty array if not found. */
export function loadUserSshConfig(): SshConfigHost[] {
  return parseUserSshConfig(loadUserSshConfigText())
}

/** No hosts when the text cannot be parsed. */
export function parseUserSshConfig(text: string): SshConfigHost[] {
  try {
    return parseSshConfig(text)
  } catch {
    // Why: a huge negated glob can exceed the RegExp size limit.
    console.warn('[ssh] Failed to parse SSH config')
    return []
  }
}

/** The Include-expanded text, which fingerprints the config for `ssh -G` caching. Empty if missing or unreadable. */
export function loadUserSshConfigText(): string {
  const configPath = join(homedir(), '.ssh', 'config')
  if (!existsSync(configPath)) {
    return ''
  }

  try {
    return expandSshConfigIncludes(configPath)
  } catch {
    console.warn(`[ssh] Failed to read SSH config at ${configPath}`)
    return ''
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
      identityFiles: entry.identityFiles,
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
