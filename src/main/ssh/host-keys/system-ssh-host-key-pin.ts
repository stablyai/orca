/** Preserve the trust decision ssh2 would have made for a host handed off to OpenSSH. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import {
  runSshG,
  siteConfigMayRestrictHostKeys,
  type SshResolvedConfig
} from '../config/ssh-g-config-resolution'
import { createCancelledConnectAttemptError } from '../connection/reconnect/ssh-connect-attempt-cancellation'
import {
  boundSshHostKeyStoreFile,
  loadTrustedHostKeys,
  trustHostKey,
  trustedHostKeysForEndpoint
} from './ssh-host-key-store'
import { hostKeyFingerprintOf } from './ssh-host-key-verifier'
import { entryMatchesCandidate, hostCandidatePasses, matchKnownHosts } from './ssh-known-hosts'
import {
  defaultKnownHostsFiles,
  HOST_KEY_SOURCE_READ_TIMEOUT_MS,
  loadKnownHostsEvidence,
  resolveKnownHostsFileList,
  resolveKnownHostsLookupHost
} from './ssh-known-hosts-source'

export type SystemSshHostKeyPolicy = {
  strict: boolean
  ask?: boolean
  globalFiles?: readonly string[]
  configFile?: string | null
  aliasClaimedByConfig?: boolean
  sessionFile?: string
  ephemeral?: boolean
  enrollment?: TrustEndpoint & { candidate: string; storeFile: string; secondaryFiles: string[] }
  /** Scope shared logins to the trust seen on this attempt, including revocations. */
  knownHostsKey: string
}

type TrustEndpoint = { host: string; port: number }
type OriginalTrust = TrustEndpoint & {
  resolved: SshResolvedConfig | null
  configFile: string | null
  ephemeral: boolean
}

function trustCandidates(endpoint: TrustEndpoint, resolved: SshResolvedConfig | null): string[] {
  const { host, isHostKeyAlias } = resolveKnownHostsLookupHost(resolved, endpoint.host)
  return hostCandidatePasses(host, endpoint.port, isHostKeyAlias).flat()
}

/** The client's built-in paths can differ even when both clients read the same config. */
async function priorTrustFiles(
  previous: SshResolvedConfig | null | undefined,
  current: SshResolvedConfig | null,
  signal: AbortSignal
): Promise<string[]> {
  if (!previous) {
    return []
  }
  const files: string[] = []
  for (const field of ['userKnownHostsFiles', 'globalKnownHostsFiles'] as const) {
    const paths = previous[field]
    const reported = current?.[field] ?? (field === 'userKnownHostsFiles' ? paths : [])
    if (paths.join('\0') !== reported.join('\0')) {
      files.push(...(await resolveKnownHostsFileList(paths, { signal })))
    }
  }
  return files
}

async function defaultGlobalFiles(sshPath: string, signal: AbortSignal): Promise<string[]> {
  // Homebrew and system OpenSSH can have different compiled-in paths.
  const defaults = await runSshG(['-F', 'none', '-G', '--', 'localhost'], signal, sshPath)
  if (defaults?.globalKnownHostsFiles.length) {
    return resolveKnownHostsFileList(defaults.globalKnownHostsFiles, { signal })
  }
  const dir =
    process.platform === 'win32'
      ? join(process.env.ProgramData || 'C:\\ProgramData', 'ssh')
      : '/etc/ssh'
  return [join(dir, 'ssh_known_hosts'), join(dir, 'ssh_known_hosts2')]
}

export async function pinSystemSshHostKey(
  endpoint: TrustEndpoint,
  selected: SshResolvedConfig | null,
  sshPath: string,
  signal: AbortSignal,
  original?: OriginalTrust
): Promise<SystemSshHostKeyPolicy> {
  return withTrustDeadline(signal, (preparation) =>
    prepareHostKeys(endpoint, selected, sshPath, preparation, original)
  )
}

/** Import only the exact key OpenSSH wrote after the user approved that fingerprint. */
export async function rememberApprovedHostKey(
  policy: SystemSshHostKeyPolicy,
  fingerprint: string,
  signal: AbortSignal
): Promise<void> {
  const { enrollment, sessionFile } = policy
  if (!enrollment || !sessionFile) {
    return
  }
  await withTrustDeadline(signal, async (preparation) => {
    const { entries } = await loadKnownHostsEvidence([sessionFile])
    preparation.throwIfAborted()
    const entry = entries.find(
      (line) =>
        !line.marker &&
        entryMatchesCandidate(line, enrollment.candidate) &&
        hostKeyFingerprintOf(line.key) === fingerprint
    )
    if (!entry) {
      throw new Error('Host key verification failed: OpenSSH did not record the approved host key.')
    }
    await trustHostKey(
      { host: enrollment.host, port: enrollment.port, key: entry.key, keyType: entry.keyType },
      enrollment.storeFile,
      { onlyIfUnknown: true, signal: preparation }
    )
  })
}

async function withTrustDeadline<T>(
  signal: AbortSignal,
  operation: (preparation: AbortSignal) => Promise<T>
): Promise<T> {
  const deadline = AbortSignal.timeout(HOST_KEY_SOURCE_READ_TIMEOUT_MS)
  const preparation = AbortSignal.any([signal, deadline])
  try {
    preparation.throwIfAborted()
    return await waitForPromiseWithSignal(operation(preparation), preparation)
  } catch (error) {
    if (signal.aborted) {
      throw createCancelledConnectAttemptError()
    }
    if (deadline.aborted) {
      throw new Error('Host key verification failed: timed out accessing SSH trust sources.')
    }
    throw error
  }
}

async function prepareHostKeys(
  endpoint: TrustEndpoint,
  selected: SshResolvedConfig | null,
  sshPath: string,
  signal: AbortSignal,
  original?: OriginalTrust
): Promise<SystemSshHostKeyPolicy> {
  const { port } = endpoint
  // Retain the saved alias and user paths on a failed probe, but get global defaults
  // from the executable that will actually check the server.
  const resolved = selected ?? original?.resolved ?? null
  const { host, isHostKeyAlias } = resolveKnownHostsLookupHost(resolved, endpoint.host)
  const storeFile = boundSshHostKeyStoreFile()
  const [userFiles, selectedGlobalFiles, trusted, previousFiles, siteMayRestrict] =
    await Promise.all([
      resolveKnownHostsFileList(
        resolved?.userKnownHostsFiles.length
          ? resolved.userKnownHostsFiles
          : defaultKnownHostsFiles(),
        { signal }
      ),
      selected?.globalKnownHostsFiles.length
        ? resolveKnownHostsFileList(selected.globalKnownHostsFiles, { signal })
        : defaultGlobalFiles(sshPath, signal),
      storeFile ? loadTrustedHostKeys(storeFile) : { records: [], unreadable: true },
      priorTrustFiles(original?.resolved, selected, signal),
      original?.configFile ? siteConfigMayRestrictHostKeys() : false
    ])
  signal.throwIfAborted()
  const globalFiles = [
    ...new Set([
      ...selectedGlobalFiles,
      // Without selected-client output we cannot assume its own user list contains
      // the original verification sources. Preserve those as read-only inputs.
      // Ephemeral hosts may read existing user trust, but must not write their rotating keys there.
      ...(!selected || original?.ephemeral ? userFiles : []),
      ...previousFiles.filter((path) => !userFiles.includes(path))
    ])
  ]
  const evidence = await loadKnownHostsEvidence([...new Set([...userFiles, ...globalFiles])])
  signal.throwIfAborted()
  if (evidence.unreadableFileCount) {
    throw new Error('Host key verification failed: could not read SSH trust sources.')
  }
  const pinned = trustedHostKeysForEndpoint(trusted.records, host, port)
  const candidates = trustCandidates(endpoint, resolved)
  if (original) {
    const previous = resolveKnownHostsLookupHost(original.resolved, original.host)
    if (previous.host.toLowerCase() !== host.toLowerCase() || original.port !== port) {
      const before = trustCandidates(original, original.resolved)
      // Never move trust to an unrelated host or silently discard an existing trust decision.
      if (
        trustedHostKeysForEndpoint(trusted.records, previous.host, original.port).length ||
        evidence.entries.some((entry) =>
          before.some((candidate) => entryMatchesCandidate(entry, candidate))
        )
      ) {
        throw new Error(
          'Host key verification failed: SSH clients disagree on a trusted host. Check HostName, Port and HostKeyAlias.'
        )
      }
    }
  }
  const entries = evidence.entries.filter((entry) =>
    candidates.some((candidate) => entryMatchesCandidate(entry, candidate))
  )
  // Withheld store records can never override an independently verified known_hosts match.
  // Other source errors can hide revocations and must fail before the handshake.
  if (trusted.unreadable && !entries.some((entry) => !entry.marker)) {
    throw new Error('Host key verification failed: could not read the SSH host key store.')
  }
  // A nonmatching bare fallback on a nonstandard port is not evidence of a changed key.
  const checks = [original?.resolved?.strictHostKeyChecking, resolved?.strictHostKeyChecking]
  const primary = candidates[0]!
  const knownPrimary = entries.some(
    (entry) => !entry.marker && entryMatchesCandidate(entry, primary)
  )
  const strict =
    siteMayRestrict ||
    checks.some((mode) => mode === 'true' || mode === 'yes' || mode === 'always') ||
    trusted.unreadable ||
    pinned.length > 0 ||
    knownPrimary ||
    entries.some((entry) => entry.marker === 'revoked')
  const policy: SystemSshHostKeyPolicy = {
    strict,
    ephemeral: original?.ephemeral,
    ask: !strict && checks.includes('ask'),
    globalFiles: globalFiles.length > selectedGlobalFiles.length ? globalFiles : undefined,
    knownHostsKey: strict
      ? createHash('sha256')
          .update(JSON.stringify([candidates, entries]))
          .digest('hex')
      : randomUUID()
  }
  // OpenSSH writes new keys only to the first file. "none" and duplicates are already removed.
  if (
    !strict &&
    storeFile &&
    (policy.ephemeral || (policy.ask && (!userFiles.length || userFiles[0] === '/dev/null')))
  ) {
    policy.enrollment = {
      host,
      port,
      candidate: primary,
      storeFile,
      secondaryFiles: policy.ephemeral ? [] : userFiles.slice(1)
    }
  }
  if (!storeFile || pinned.length === 0) {
    return policy
  }
  // A port-qualified pin would prevent OpenSSH from trying a valid bare-host key.
  const bare = candidates[1]
  const name = bare && !knownPrimary && entries.some((entry) => !entry.marker) ? bare : primary
  const lines = pinned
    .filter(({ keyType, key }) => {
      const query = { host, port, keyType, key: Buffer.from(key, 'base64'), isHostKeyAlias }
      const outcome = matchKnownHosts(entries, query)
      // OpenSSH already has an exact match. A different key type alone cannot overrule
      // an exact Orca pin, but a same-type change or revocation always does.
      return outcome === 'unknown-type-known-host' || outcome === 'unknown' || outcome === 'ca-only'
    })
    .map(({ keyType, key }) => `${name} ${keyType} ${key}\n`)
    .join('')
  if (!lines) {
    return policy
  }
  const directory = `${storeFile}.pins`
  const pinFile = join(directory, createHash('sha256').update(lines).digest('hex').slice(0, 32))
  try {
    await mkdir(directory, { recursive: true })
    signal.throwIfAborted()
    await writeFileDurable(durableWriteTempPath(pinFile), pinFile, lines, 0o600)
  } catch (error) {
    signal.throwIfAborted()
    if (!entries.some((entry) => !entry.marker)) {
      throw new Error('Host key verification failed: could not publish the saved host key.', {
        cause: error
      })
    }
    // Only an independent known_hosts match can still log in under strict checking.
    console.warn('[ssh] Could not publish the saved key. Requiring a known_hosts match:', error)
    return policy
  }
  return { ...policy, globalFiles: [...globalFiles, pinFile] }
}
