import type {
  SshConfigHostListResult,
  SshConfigHostResolution,
  SshConfigHostSummary,
  SshTarget
} from '../../../shared/remote-runtime/ssh/ssh-types'
import { SSH_CONFIG_HOST_RESULT_LIMIT } from '../../../shared/remote-runtime/ssh/ssh-types'
import { normalizeSshConfigAlias } from '../../../shared/remote-runtime/ssh/ssh-config-alias'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery,
  type ComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { activeSshConfigProxy, loadUserSshConfig, type SshConfigHost } from './ssh-config-parser'
import { resolveWithSshG, type SshResolvedConfig } from './ssh-g-config-resolution'

// Cache parsing/Include expansion for picker keystrokes; refresh when reopened.
let cachedConfigHosts: SshConfigHost[] | null = null

function getUserSshConfigHosts(refresh: boolean): SshConfigHost[] {
  if (refresh || cachedConfigHosts === null) {
    cachedConfigHosts = loadUserSshConfig()
  }
  return cachedConfigHosts
}

export function searchSshConfigHosts(
  hosts: SshConfigHost[],
  existingTargets: readonly Pick<SshTarget, 'configHost' | 'label'>[],
  query = '',
  suppressedAliases: readonly string[] = [],
  // Aliases the import skips because an existing target already has their route.
  routeDuplicateAliases: ReadonlySet<string> = new Set()
): SshConfigHostListResult {
  const existingAliases = new Set(
    existingTargets.flatMap((target) =>
      [target.configHost, target.label].map(normalizeSshConfigAlias).filter(Boolean)
    )
  )
  const normalizedQuery = toComposedSearchQuery(foldSearchText(query.trim()))
  const suppressedAliasSet = new Set(suppressedAliases.map(normalizeSshConfigAlias))
  const summaries: SshConfigHostSummary[] = []
  // All that Restore brings back, so neither the limit nor the query applies.
  const removedAliases: string[] = []
  const seenAliases = new Set<string>()
  let totalHostCount = 0
  let newHostCount = 0
  let matchCount = 0

  for (const entry of hosts) {
    const normalizedAlias = normalizeSshConfigAlias(entry.host)
    if (seenAliases.has(normalizedAlias)) {
      continue
    }
    seenAliases.add(normalizedAlias)
    const aliasInOrca = existingAliases.has(normalizedAlias)
    const alreadyInOrca = aliasInOrca || routeDuplicateAliases.has(normalizedAlias)
    // Tombstones suppress bulk import, not picker visibility, so deleting a target cannot make config look empty.
    // Alias-only, because Restore re-adopts by alias.
    const previouslyRemoved = !aliasInOrca && suppressedAliasSet.has(normalizedAlias)
    if (previouslyRemoved) {
      removedAliases.push(entry.host)
    }
    totalHostCount += 1
    // Match passive import: Add all preserves tombstones.
    newHostCount += alreadyInOrca || suppressedAliasSet.has(normalizedAlias) ? 0 : 1
    if (!matchesQuery(entry, normalizedQuery)) {
      continue
    }
    matchCount += 1
    if (summaries.length < SSH_CONFIG_HOST_RESULT_LIMIT) {
      summaries.push(toSummary(entry, alreadyInOrca, previouslyRemoved))
    }
  }

  return {
    hosts: summaries,
    totalHostCount,
    newHostCount,
    matchCount,
    hasMore: matchCount > summaries.length,
    removedAliases
  }
}

export function listUserSshConfigHostSummaries(
  existingTargets: readonly Pick<SshTarget, 'configHost' | 'label'>[],
  query?: string,
  suppressedAliases?: readonly string[],
  options?: { refresh?: boolean; routeDuplicateAliases?: ReadonlySet<string> }
): SshConfigHostListResult {
  return searchSshConfigHosts(
    getUserSshConfigHosts(options?.refresh === true),
    existingTargets,
    query,
    suppressedAliases,
    options?.routeDuplicateAliases
  )
}

export async function resolveUserSshConfigHost(
  alias: string,
  resolver: (host: string) => Promise<SshResolvedConfig | null> = resolveWithSshG,
  // Re-read config so aliases removed after picker opening cannot become targets.
  loadConfigHosts: () => SshConfigHost[] = () => getUserSshConfigHosts(true)
): Promise<SshConfigHostResolution | null> {
  const configHosts = loadConfigHosts()
  // ssh -G resolves unknown aliases too; only mint targets still present in config.
  if (!configHostMatches(configHosts, alias)) {
    return null
  }
  const resolved = await resolver(alias)
  if (!resolved?.hostname) {
    return null
  }
  return {
    alias,
    hostname: resolved.hostname,
    port: resolved.port,
    username: resolved.user ?? '',
    identityFiles: resolved.identityFile,
    ...(resolved.identityAgent ? { identityAgent: resolved.identityAgent } : {}),
    identitiesOnly: resolved.identitiesOnly,
    forwardAgent: resolved.forwardAgent,
    // Honor explicit Host GSSAPI only; inherited distro defaults must not force an unrequested GSSAPI-first handshake.
    gssapiAuthentication: configHostRequestsGssapi(configHosts, alias),
    ...(resolved.proxyCommand ? { proxyCommand: resolved.proxyCommand } : {}),
    proxyUseFdpass: resolved.proxyUseFdpass,
    ...(resolved.proxyJump ? { jumpHost: resolved.proxyJump } : {})
  }
}

function configHostMatches(hosts: readonly SshConfigHost[], alias: string): boolean {
  const normalized = normalizeSshConfigAlias(alias)
  return Boolean(normalized) && hosts.some((entry) => matchesAlias(entry, normalized))
}

function configHostRequestsGssapi(hosts: readonly SshConfigHost[], alias: string): boolean {
  const normalized = normalizeSshConfigAlias(alias)
  return hosts.some((entry) => matchesAlias(entry, normalized) && entry.gssapiAuthentication)
}

function matchesAlias(entry: SshConfigHost, normalizedAlias: string): boolean {
  return normalizeSshConfigAlias(entry.host) === normalizedAlias
}

function toSummary(
  entry: SshConfigHost,
  alreadyInOrca: boolean,
  previouslyRemoved = false
): SshConfigHostSummary {
  const proxyCommand = activeSshConfigProxy(entry.proxyCommand)
  const jumpHost = activeSshConfigProxy(entry.proxyJump)
  return {
    alias: entry.host,
    hostname: entry.hostname || entry.host,
    port: entry.port ?? 22,
    username: entry.user ?? '',
    ...(entry.identityFile ? { identityFile: entry.identityFile } : {}),
    ...(proxyCommand ? { proxyCommand } : {}),
    ...(jumpHost ? { jumpHost } : {}),
    alreadyInOrca,
    ...(previouslyRemoved ? { previouslyRemoved: true } : {})
  }
}

function matchesQuery(entry: SshConfigHost, query: ComposedSearchQuery): boolean {
  return (
    !query.lower ||
    includesComposedSearchText(foldSearchText(entry.host), query) ||
    includesComposedSearchText(foldSearchText(entry.hostname ?? entry.host), query) ||
    includesComposedSearchText(foldSearchText(entry.user ?? ''), query)
  )
}
