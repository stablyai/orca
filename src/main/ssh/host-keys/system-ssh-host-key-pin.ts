/** Preserve the trust decision ssh2 would have made for a host handed off to OpenSSH. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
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
  forwardAgent?: boolean
  globalFiles?: readonly string[]
  /** On a trust change, supply only the current, independent files for a new handshake. */
  refreshTrust?: (signal?: AbortSignal) => Promise<readonly string[] | undefined>
  configFile?: string | null
  aliasClaimedByConfig?: boolean
  sessionFile?: string
  ephemeral?: boolean
  acceptNew?: boolean
  enrollment?: TrustEndpoint & { candidate: string; storeFile: string; secondaryFiles: string[] }
  /** Scope shared logins to the trust seen on this attempt, including revocations. */
  knownHostsKey: string
}

type TrustEndpoint = { host: string; port: number }

/** Unattended runtimes do not have an askpass directory to hold their temporary key. */
export async function createEphemeralHostKeyFile(): Promise<{
  sessionKnownHostsFile: string
  dispose: () => Promise<void>
}> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-ssh-runtime-'))
  return {
    sessionKnownHostsFile: join(dir, 'known_hosts'),
    dispose: () => rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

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
  const deadline = AbortSignal.timeout(HOST_KEY_SOURCE_READ_TIMEOUT_MS)
  const { policy, pin } = await withTrustDeadline(
    signal,
    (preparation) => prepareHostKeys(endpoint, selected, sshPath, preparation, signal, original),
    deadline
  )
  if (!pin) {
    return policy
  }
  try {
    // Keep the original deadline, but distinguish a stalled optional write from incomplete reads.
    await withTrustDeadline(
      signal,
      async (publication) => {
        await mkdir(pin.directory, { recursive: true })
        publication.throwIfAborted()
        await writeFileDurable(durableWriteTempPath(pin.file), pin.file, pin.lines, 0o600)
      },
      deadline
    )
  } catch (error) {
    if (signal.aborted) {
      throw createCancelledConnectAttemptError()
    }
    if (!pin.independentTrust) {
      throw new Error('Host key verification failed: could not publish the saved host key.', {
        cause: error
      })
    }
    console.warn('[ssh] Could not publish the saved key. Requiring a known_hosts match:', error)
    return policy
  }
  return { ...policy, globalFiles: [...pin.globalFiles, pin.file], refreshTrust: pin.refreshTrust }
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
  operation: (preparation: AbortSignal) => Promise<T>,
  deadline = AbortSignal.timeout(HOST_KEY_SOURCE_READ_TIMEOUT_MS)
): Promise<T> {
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

async function readTrustFiles(
  selected: SshResolvedConfig | null,
  sshPath: string,
  signal: AbortSignal,
  original?: OriginalTrust
) {
  const resolved = selected ?? original?.resolved ?? null
  const [userFiles, selectedGlobalFiles, previousFiles] = await Promise.all([
    resolveKnownHostsFileList(
      resolved?.userKnownHostsFiles.length
        ? resolved.userKnownHostsFiles
        : defaultKnownHostsFiles(),
      { signal }
    ),
    selected?.globalKnownHostsFiles.length
      ? resolveKnownHostsFileList(selected.globalKnownHostsFiles, { signal })
      : defaultGlobalFiles(sshPath, signal),
    priorTrustFiles(original?.resolved, selected, signal)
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
  const files = [...new Set([...userFiles, ...globalFiles])]
  const evidence = await loadKnownHostsEvidence(files)
  signal.throwIfAborted()
  if (evidence.unreadableFileCount) {
    throw new Error('Host key verification failed: could not read SSH trust sources.')
  }
  return { files, userFiles, globalFiles, selectedGlobalFiles, evidence }
}

type PreparedTrust = {
  policy: SystemSshHostKeyPolicy
  pin?: {
    directory: string
    file: string
    lines: string
    globalFiles: string[]
    independentTrust: boolean
    refreshTrust: NonNullable<SystemSshHostKeyPolicy['refreshTrust']>
  }
}

/** Compare only this endpoint. A new algorithm need not invalidate an exact pin. */
function projectedTrust(
  endpoint: TrustEndpoint,
  resolved: SshResolvedConfig | null,
  evidence: Awaited<ReturnType<typeof loadKnownHostsEvidence>>,
  pinned: ReturnType<typeof trustedHostKeysForEndpoint>
) {
  const { port } = endpoint
  const { host, isHostKeyAlias } = resolveKnownHostsLookupHost(resolved, endpoint.host)
  const candidates = trustCandidates(endpoint, resolved)
  const entries = evidence.entries.filter((entry) =>
    candidates.some((candidate) => entryMatchesCandidate(entry, candidate))
  )
  const primary = candidates[0]!
  const knownPrimary = entries.some(
    (entry) => !entry.marker && entryMatchesCandidate(entry, primary)
  )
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
  const key = createHash('sha256')
    .update(JSON.stringify([candidates, entries]))
    .digest('hex')
  return { entries, primary, knownPrimary, lines, key }
}

async function prepareHostKeys(
  endpoint: TrustEndpoint,
  selected: SshResolvedConfig | null,
  sshPath: string,
  signal: AbortSignal,
  session: AbortSignal,
  original?: OriginalTrust
): Promise<PreparedTrust> {
  const { port } = endpoint
  // Retain the saved alias and user paths on a failed probe, but get global defaults
  // from the executable that will actually check the server.
  const resolved = selected ?? original?.resolved ?? null
  const { host } = resolveKnownHostsLookupHost(resolved, endpoint.host)
  const storeFile = boundSshHostKeyStoreFile()
  const readFiles = (reading: AbortSignal) => readTrustFiles(selected, sshPath, reading, original)
  const [{ userFiles, globalFiles, selectedGlobalFiles, evidence }, trusted, siteMayRestrict] =
    await Promise.all([
      readFiles(signal),
      storeFile ? loadTrustedHostKeys(storeFile) : { records: [], unreadable: true },
      original?.configFile ? siteConfigMayRestrictHostKeys() : false
    ])
  signal.throwIfAborted()
  const pinned = trustedHostKeysForEndpoint(trusted.records, host, port)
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
  const { entries, primary, knownPrimary, lines, key } = projectedTrust(
    endpoint,
    resolved,
    evidence,
    pinned
  )
  // Recheck the actual projection before handing OpenSSH a persistent or session pin.
  // First contact can also become a known host in a user file while this session is open.
  const refreshTrust = (operation?: AbortSignal) =>
    withTrustDeadline(
      operation ? AbortSignal.any([session, operation]) : session,
      async (reading) => {
        const [fresh, store] = await Promise.all([
          readFiles(reading),
          storeFile && pinned.length ? loadTrustedHostKeys(storeFile) : null
        ])
        reading.throwIfAborted()
        const currentPins = store ? trustedHostKeysForEndpoint(store.records, host, port) : []
        const current = projectedTrust(endpoint, resolved, fresh.evidence, currentPins)
        const changed = lines ? current.lines !== lines : current.key !== key
        return changed ? fresh.files : undefined
      }
    )
  // Withheld store records can never override an independently verified known_hosts match.
  // Other source errors can hide revocations and must fail before the handshake.
  if (trusted.unreadable && !entries.some((entry) => !entry.marker)) {
    throw new Error('Host key verification failed: could not read the SSH host key store.')
  }
  // A nonmatching bare fallback on a nonstandard port is not evidence of a changed key.
  const checks = [original?.resolved?.strictHostKeyChecking, resolved?.strictHostKeyChecking]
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
    // Never override a stricter client whose effective configuration we could not read.
    acceptNew: Boolean(original?.ephemeral && selected && !strict),
    ask: !strict && checks.includes('ask'),
    globalFiles: globalFiles.length > selectedGlobalFiles.length ? globalFiles : undefined,
    refreshTrust: strict ? undefined : refreshTrust,
    knownHostsKey: strict ? key : randomUUID()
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
  if (!storeFile || !lines) {
    return { policy }
  }
  const directory = `${storeFile}.pins`
  return {
    policy,
    pin: {
      directory,
      file: join(directory, createHash('sha256').update(lines).digest('hex').slice(0, 32)),
      lines,
      globalFiles,
      refreshTrust,
      independentTrust: entries.some((entry) => !entry.marker)
    }
  }
}
