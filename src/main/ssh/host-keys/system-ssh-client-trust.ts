/** Resolve the original and selected clients' grants for a single OpenSSH lookup. */
import { createHash } from 'node:crypto'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import { matchTrustedHostKeys, trustedHostKeysForEndpoint } from './ssh-host-key-store'
import {
  entryMatchesCandidate,
  hostCandidatePasses,
  matchKnownHosts,
  originalCertificateLines,
  type KnownHostsEntry
} from './ssh-known-hosts'
import { resolveKnownHostsLookupHost } from './ssh-known-hosts-source'

export type TrustEndpoint = { host: string; port: number }
type ClientSources = {
  before: KnownHostsEntry[]
  added: KnownHostsEntry[]
  originalText: string
  supplemental: boolean
  revocations: string
}
export type OriginalTrust = TrustEndpoint & {
  resolved: SshResolvedConfig | null
  siteMayRestrict?: boolean
  bindImplicitAlias?: boolean
  configFile: string | null
  ephemeral: boolean
}

function trustCandidates(endpoint: TrustEndpoint, resolved: SshResolvedConfig | null): string[] {
  const { host, isHostKeyAlias } = resolveKnownHostsLookupHost(resolved, endpoint.host)
  return hostCandidatePasses(host, endpoint.port, isHostKeyAlias).flat()
}

/** Compare only this endpoint. A new algorithm need not invalidate an exact pin. */
export function projectClientTrust(
  endpoint: TrustEndpoint,
  resolved: SshResolvedConfig | null,
  sources: ClientSources,
  records: TrustedRecords,
  original?: OriginalTrust
) {
  const { port } = endpoint
  const { host, isHostKeyAlias } = resolveKnownHostsLookupHost(resolved, endpoint.host)
  const candidates = trustCandidates(endpoint, resolved)
  const primary = candidates[0]!
  // Only OpenSSH can decide whether an opaque certificate blocks fallback.
  // Leave the native lookup intact and restrict the extra files to revocations.
  const certificates = originalCertificateLines(sources.originalText, primary)
  const nativeOnly = certificates.length > 0
  const pinned = trustedHostKeysForEndpoint(records, host, port)
  const originalStrict =
    nativeOnly ||
    original?.siteMayRestrict === true ||
    ['yes', 'true', 'always'].includes(original?.resolved?.strictHostKeyChecking ?? '')
  // A strict original lookup must succeed on its own. The selected client's
  // additional files can revoke that grant, never supply it (even via a CA).
  const added = originalStrict
    ? sources.added.filter((entry) => entry.marker === 'revoked')
    : sources.added
  const denied = original
    ? deniedClientKeys(endpoint, resolved, original, { ...sources, added }, records, originalStrict)
    : new Set<KnownHostsEntry>()
  // A vetoed grant is never evidence against a different, valid store pin.
  const entries = [...sources.before, ...added].filter(
    (entry) =>
      !denied.has(entry) && candidates.some((candidate) => entryMatchesCandidate(entry, candidate))
  )
  const primaryKeys = entries.filter(
    (entry) => !entry.marker && entryMatchesCandidate(entry, primary)
  )
  const knownPrimary = nativeOnly || primaryKeys.length > 0
  // A port-qualified pin would prevent OpenSSH from trying a valid bare-host key.
  const bare = candidates[1]
  const blocked = [...denied].filter((entry) => !entry.marker)
  // Bind both clients' decisions to one revision, even if a supplemental
  // file is empty or absent now. A new grant there could bypass a veto.
  const snapshot = Boolean(
    original &&
    sources.supplemental &&
    (originalStrict ||
      pinned.length ||
      denied.size ||
      sources.before.some((entry) => candidates.some((name) => entryMatchesCandidate(entry, name))))
  )
  // Keep revocations verbatim: OpenSSH can recognize certificate records
  // outside our plain-key parser. A denied CA is not a revoked plain key.
  const supplemental = snapshot
    ? added
        .filter((entry) => entry.marker !== 'revoked' && !denied.has(entry))
        .map((entry) => {
          const names = candidates.filter((name) => entryMatchesCandidate(entry, name))
          if (!names.length) {
            return ''
          }
          const marker = entry.marker ? `@${entry.marker} ` : ''
          return `${marker}${names.join(',')} ${entry.keyType} ${entry.key.toString('base64')}\n`
        })
        .join('')
    : ''
  const vetoes = blocked
    .map(
      (entry) =>
        `@revoked ${candidates.join(',')} ${entry.keyType} ${entry.key.toString('base64')}\n`
    )
    .join('')
  // A supplemental port entry can block the original bare lookup even when
  // it repeats just one of several equally valid keys. An original port
  // entry, on the other hand, already made that fallback inactive.
  const shadowed =
    bare &&
    !nativeOnly &&
    !primaryKeys.some((entry) => sources.before.includes(entry)) &&
    (knownPrimary || blocked.some((entry) => entryMatchesCandidate(entry, primary)))
  const restored = shadowed
    ? restoreBareKeys(primary, bare, sources.before, [
        ...primaryKeys,
        ...blocked,
        ...entries.filter((entry) => entry.marker === 'revoked')
      ])
    : ''
  const name =
    bare && !knownPrimary && !shadowed && entries.some((entry) => !entry.marker) ? bare : primary
  const lines = (nativeOnly ? [] : pinned)
    .filter(({ keyType, key }) => {
      const query = { host, port, keyType, key: Buffer.from(key, 'base64'), isHostKeyAlias }
      // Without the original -G, a selected file may also be an original source.
      // Its conflicts can veto a pin but cannot supply a grant.
      if (original?.resolved === null && matchKnownHosts(blocked, query) === 'mismatch') {
        return false
      }
      const outcome = matchKnownHosts(entries, query)
      // OpenSSH already has an exact match. A different key type alone cannot overrule
      // an exact Orca pin, but a same-type change or revocation always does.
      return outcome === 'unknown-type-known-host' || outcome === 'unknown' || outcome === 'ca-only'
    })
    .map(({ keyType, key }) => `${name} ${keyType} ${key}\n`)
    .join('')
  const key = createHash('sha256')
    .update(JSON.stringify([candidates, entries, certificates]))
    .update(vetoes)
    // Moving an unchanged port record between files can end the bare fallback.
    .update(restored)
    .digest('hex')
  // An unrelated literal DNS name cannot match this lookup. Keep unknown
  // records, wildcards, hashes and address checks for OpenSSH to evaluate.
  const revoked = sources.added.filter((entry) => entry.marker === 'revoked')
  const requiresRevocations =
    revoked.length !== sources.revocations.split('\n').length - 1 ||
    revoked.some(
      (entry) =>
        entry.negations.length ||
        !entry.patterns.length ||
        entry.patterns.some((name) => !/^[a-z][a-z0-9.-]*$/.test(name)) ||
        candidates.some((name) => entryMatchesCandidate(entry, name))
    )
  return {
    host,
    pinned,
    entries,
    primary,
    knownPrimary,
    lines:
      (snapshot ? sources.originalText + sources.revocations + supplemental : '') +
      vetoes +
      restored +
      lines,
    snapshot,
    requiresRevocations,
    key,
    hasVeto: denied.size > 0
  }
}

type TrustedRecords = ReturnType<typeof trustedHostKeysForEndpoint>

/** Only an original, active bare grant can be carried to the port lookup. */
function restoreBareKeys(
  primary: string,
  bare: string,
  original: KnownHostsEntry[],
  excluded: KnownHostsEntry[]
): string {
  const seen = new Set(excluded.map((entry) => entry.key.toString('base64')))
  let restored = ''
  for (const entry of original) {
    if (entry.marker || !entryMatchesCandidate(entry, bare)) {
      continue
    }
    const key = entry.key.toString('base64')
    if (!seen.has(key)) {
      restored += `${primary} ${entry.keyType} ${key}\n`
      seen.add(key)
    }
  }
  return restored
}

function deniedClientKeys(
  endpoint: TrustEndpoint,
  resolved: SshResolvedConfig | null,
  original: OriginalTrust,
  sources: ClientSources,
  records: TrustedRecords,
  originalStrict: boolean
): Set<KnownHostsEntry> {
  const { host, isHostKeyAlias } = resolveKnownHostsLookupHost(resolved, endpoint.host)
  const previous = resolveKnownHostsLookupHost(original.resolved, original.host)
  if (
    previous.host.toLowerCase() !== host.toLowerCase() ||
    original.port !== endpoint.port ||
    (endpoint.port !== 22 && previous.isHostKeyAlias !== isHostKeyAlias)
  ) {
    const before = trustCandidates(original, original.resolved)
    if (
      originalStrict ||
      trustedHostKeysForEndpoint(records, previous.host, original.port).length ||
      [...sources.before, ...sources.added].some((entry) =>
        before.some((name) => entryMatchesCandidate(entry, name))
      )
    ) {
      throw new Error(
        'Host key verification failed: SSH clients disagree on a trusted host. Check HostName, Port and HostKeyAlias.'
      )
    }
  }

  // OpenSSH takes any exact match across its inputs. Veto only conflicting keys
  // in this login's private file, leaving other original matches available.
  const names = trustCandidates(endpoint, resolved)
  const primary = names[0]!
  const hasPortEntry =
    names.length > 1 &&
    [...sources.before, ...sources.added].some(
      (entry) => !entry.marker && entryMatchesCandidate(entry, primary)
    )
  const prior = sources.before.filter((entry) =>
    names.some((name) => entryMatchesCandidate(entry, name))
  )
  const hasTrust =
    prior.length > 0 || trustedHostKeysForEndpoint(records, host, endpoint.port).length > 0
  const denied = new Set<KnownHostsEntry>()
  for (const entry of sources.added) {
    if (entry.marker === 'revoked' || !names.some((name) => entryMatchesCandidate(entry, name))) {
      continue
    }
    if (entry.marker === 'cert-authority') {
      // Reject grants from a new issuer, preserving any CA the original policy already trusts.
      if (
        hasTrust &&
        !prior.some((old) => old.marker === 'cert-authority' && old.key.equals(entry.key))
      ) {
        denied.add(entry)
      }
      continue
    }
    if (hasPortEntry && !entryMatchesCandidate(entry, primary)) {
      continue
    }
    const query = {
      host,
      port: endpoint.port,
      isHostKeyAlias,
      key: entry.key,
      keyType: entry.keyType
    }
    const known = matchKnownHosts(sources.before, query)
    const saved = matchTrustedHostKeys(records, query)
    if (
      known === 'mismatch' ||
      known === 'revoked' ||
      (known === 'unknown-type-known-host' && saved !== 'match') ||
      (known !== 'match' && (saved === 'mismatch' || saved === 'unknown-type-known-host'))
    ) {
      denied.add(entry)
    }
  }
  return denied
}
