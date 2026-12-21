import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { expandSshConfigIncludes, type ExpandedSshConfig } from './ssh-config-include-expander'
import { resolveSshConfigHomePath } from './ssh-config-path-expansion'
import {
  parseSshConfigDirective,
  splitOpenSshArguments,
  type SshConfigDirective
} from './ssh-config-arguments'
import {
  createHostBlockMatcher,
  parseSshConfigHostBlock,
  type HostBlockMatch,
  type SshConfigHostBlock
} from './ssh-config-host-block'
import {
  activeSshConfigProxy,
  applySshConfigValue,
  createLiteralSshAuth,
  SSH_CONFIG_HOST_KEYS,
  type SshConfigHost
} from './ssh-config-host-values'

export { activeSshConfigProxy, type SshConfigHost } from './ssh-config-host-values'

type HostBlockDirective = {
  /** Null for a Match line. */
  block: SshConfigHostBlock | null
  /** Entries for the aliases the block names, resolved once while registering aliases. */
  named: SshConfigHost[]
  scopeLines?: readonly string[]
  inherited?: HostBlockMatch<SshConfigHost>
}

const NO_HOSTS: readonly SshConfigHost[] = []

// Why: ssh keeps only the first of ProxyJump/ProxyCommand, and `none` means no key only when no line
// names one, so an unknown value for the first key leaves the second unknown too.
const LINKED_UNKNOWN_KEYS: Readonly<Record<string, readonly string[]>> = {
  proxycommand: ['proxycommand', 'proxyjump'],
  // Even ProxyJump none can suppress a later command on some clients (Win32-OpenSSH 10.0).
  proxyjump: ['proxyjump', 'proxycommand'],
  identityfile: ['identityfile', 'none']
}

/** Parse concrete OpenSSH Host aliases, including multi-pattern blocks; exclude wildcard-only targets. */
export function parseSshConfig(content: string): SshConfigHost[] {
  return parseSshConfigLines(content.split('\n'))
}

function parseSshConfigLines(
  lines: readonly string[],
  includeScopes?: ExpandedSshConfig['includeScopes']
): SshConfigHost[] {
  // Why: OpenSSH applies every matching Host block, so a repeated alias keeps filling its first entry.
  const hostsByAlias = new Map<string, SshConfigHost>()
  const directives: (SshConfigDirective | HostBlockDirective)[] = []
  const initial: HostBlockDirective = { block: parseSshConfigHostBlock('*'), named: [] }
  const enclosing: HostBlockDirective[] = []
  let current = initial
  for (let i = 0; i < lines.length; i++) {
    const scopeLines = includeScopes?.[i]
    const depth = scopeLines?.length ?? 0
    // Each included file ends with a synthetic header. Resume the original match without recharging the glob budget.
    if (depth < enclosing.length) {
      current = enclosing[depth]
      enclosing.length = depth
      directives.push(current)
      continue
    }
    while (enclosing.length < depth) {
      enclosing.push(current)
    }
    const directive = parseSshConfigDirective(lines[i])
    if (directive?.key === 'match') {
      current = { block: null, named: [], scopeLines }
      directives.push(current)
      continue
    }
    if (directive?.key !== 'host') {
      if (directive && SSH_CONFIG_HOST_KEYS.has(directive.key)) {
        directives.push(directive)
      }
      continue
    }
    const block = parseSshConfigHostBlock(directive.rawValue)
    const named = block.aliases.map((alias) => {
      const entry = hostsByAlias.get(alias) ?? { host: alias }
      hostsByAlias.set(alias, entry)
      return entry
    })
    current = { block, named, scopeLines }
    directives.push(current)
  }

  // Every alias is registered before any values apply, since Host * can precede the aliases it covers.
  const hosts = [...hostsByAlias.values()]
  const matcher = createHostBlockMatcher(hostsByAlias, hosts)
  // Hosts a block names take its values as their own; hosts it matches by glob take them as defaults.
  current = initial
  // A literal key wins. Null reserves a tokenized fallback that only ssh -G can expand.
  const wildcardIdentityFiles = new Map<SshConfigHost, string | null>()
  const literalAuth = createLiteralSshAuth()
  const wildcardNoKey = new Set<SshConfigHost>()
  // An earlier Match or skipped block may have claimed a key. Keep literal imports and omit guesses.
  const keysUnknownOnEveryHost = new Set<string>()
  const unknownKeysByHost = new Map<SshConfigHost, Set<string>>()
  const unknownFor = (host: SshConfigHost, key: string): boolean =>
    keysUnknownOnEveryHost.has(key) || unknownKeysByHost.get(host)?.has(key) === true
  const markUnknown = (targets: readonly SshConfigHost[], key: string): void => {
    for (const unknownKey of LINKED_UNKNOWN_KEYS[key] ?? [key]) {
      if (targets === hosts) {
        keysUnknownOnEveryHost.add(unknownKey)
        continue
      }
      for (const host of targets) {
        let keys = unknownKeysByHost.get(host)
        if (!keys) {
          keys = new Set()
          unknownKeysByHost.set(host, keys)
        }
        keys.add(unknownKey)
      }
    }
  }
  const knownTargets = (
    targets: readonly SshConfigHost[],
    key: string
  ): readonly SshConfigHost[] => {
    if (keysUnknownOnEveryHost.has(key)) {
      return NO_HOSTS
    }
    return unknownKeysByHost.size === 0
      ? targets
      : targets.filter((host) => !unknownKeysByHost.get(host)?.has(key))
  }
  // A catch-all can recur thousands of times in a generated config. Apply each key once per scope.
  const inheritedKeys = new WeakMap<readonly SshConfigHost[], Set<string>>()
  const keysSetInBlock = new Set<string>()

  for (const directive of directives) {
    if ('block' in directive) {
      current = directive
      keysSetInBlock.clear()
      continue
    }

    const { key, rawValue } = directive
    const value = parseScalarConfigValue(rawValue)
    // Why: an empty IdentityFile names no key.
    if (key === 'identityfile' && !value) {
      continue
    }
    // `IdentityFile none` and a key path fill different fields.
    const filledKey = key === 'identityfile' && value.toLowerCase() === 'none' ? 'none' : key
    if (keysSetInBlock.has(filledKey)) {
      continue
    }
    keysSetInBlock.add(filledKey)

    literalAuth.record(key, value, rawValue, current.named)
    applySshConfigValue(key, value, rawValue, current.named)
    // Saved targets have no FD-passing flag. Only ssh -G knows the effective proxy transport.
    if (key === 'proxyusefdpass' || current.block?.globs.length === 0) {
      continue
    }
    current.inherited ??= matcher.match(current.block, current.scopeLines)
    const { targets, unknown } = current.inherited
    if (targets.length === 0) {
      continue
    }
    let seen = inheritedKeys.get(targets)
    if (!seen) {
      seen = new Set()
      inheritedKeys.set(targets, seen)
    }
    if (seen.has(filledKey)) {
      continue
    }
    seen.add(filledKey)
    if (unknown) {
      markUnknown(targets, filledKey)
      continue
    }
    const wildcardTargets = knownTargets(targets, filledKey)
    if (wildcardTargets.length === 0) {
      continue
    }
    if (filledKey === 'none') {
      for (const host of wildcardTargets) {
        wildcardNoKey.add(host)
      }
      continue
    }
    if (filledKey !== 'identityfile') {
      applySshConfigValue(key, value, rawValue, wildcardTargets, true)
      continue
    }
    const resolvedPath = /%|\$\{/.test(value) ? null : resolveSshConfigHomePath(value)
    for (const host of wildcardTargets) {
      if (!wildcardIdentityFiles.has(host)) {
        wildcardIdentityFiles.set(host, resolvedPath)
      }
    }
  }

  for (const host of hosts) {
    const wildcardIdentityFile = wildcardIdentityFiles.get(host)
    if (wildcardIdentityFile && host.identityFile === undefined) {
      host.identityFile = wildcardIdentityFile
      host.inheritedIdentityFile = true
    }
    // `IdentityFile none` only means no key when no line names a real one.
    if (host.identityFile || wildcardIdentityFile === null) {
      delete host.identityFileNone
    } else if (wildcardNoKey.has(host) && !unknownFor(host, 'identityfile')) {
      host.identityFileNone = true
    }
    literalAuth.preserve(host)
  }
  const skippedGlobBlocks = matcher.skippedGlobBlocks()
  if (skippedGlobBlocks > 0) {
    console.warn(
      `[ssh] SSH config too large: ${skippedGlobBlocks} wildcard Host blocks were not applied to imported hosts`
    )
  }
  return hosts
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
      const patterns = splitOpenSshArguments(directive.rawValue)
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

function parseScalarConfigValue(input: string): string {
  // OpenSSH scalar values discard wrapping quotes and inline comments.
  return splitOpenSshArguments(input)[0] ?? ''
}

/** Read and parse the user's ~/.ssh/config file. Returns empty array if not found. */
export function loadUserSshConfig(): SshConfigHost[] {
  return loadUserSshConfigWithText().hosts
}

export type UserSshConfig = {
  hosts: SshConfigHost[]
  text: string
  includeRanges: ExpandedSshConfig['includeRanges']
}

/** Identical expanded text can have different enclosing Host blocks when Include boundaries change. */
export function loadUserSshConfigWithText(options?: { parseHosts?: boolean }): UserSshConfig {
  const configPath = join(homedir(), '.ssh', 'config')
  if (!existsSync(configPath)) {
    return { hosts: [], text: '', includeRanges: [] }
  }
  try {
    const { lines, includeScopes, includeRanges } = expandSshConfigIncludes(configPath)
    return {
      hosts: options?.parseHosts === false ? [] : parseSshConfigLines(lines, includeScopes),
      text: lines.join('\n'),
      includeRanges
    }
  } catch {
    console.warn(`[ssh] Failed to read SSH config at ${configPath}`)
    return { hosts: [], text: '', includeRanges: [] }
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

    // An unresolved service name must never overwrite a working saved port with the default.
    if (seenLabels.has(label) || typeof entry.port === 'string') {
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
      inheritedIdentityFile: entry.inheritedIdentityFile,
      inheritedIdentityAgent: entry.inheritedIdentityAgent,
      fallbackIdentityAgent: entry.fallbackIdentityAgent,
      inheritedProxy: entry.inheritedProxy,
      identityFile: entry.identityFile,
      identityFileNone: entry.fallbackRestrictions?.identityFileNone ?? entry.identityFileNone,
      identityAgent: entry.identityAgent,
      identitiesOnly: entry.fallbackRestrictions?.identitiesOnly ?? entry.identitiesOnly,
      gssapiAuthentication:
        entry.fallbackRestrictions?.gssapiAuthentication ?? entry.gssapiAuthentication,
      proxyCommand: activeSshConfigProxy(entry.proxyCommand),
      jumpHost: activeSshConfigProxy(entry.proxyJump)
    })
  }

  return targets
}
