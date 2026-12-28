/**
 * OpenSSH cannot read Orca's store. Project applicable keys into the login's private
 * directory, scope masters to the underlying trust, and recheck each possible new
 * handshake. Only an explicit target fingerprint approval may enroll a standard host.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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
  matchTrustedHostKeys,
  trustHostKey,
  trustedHostKeysForEndpoint
} from './ssh-host-key-store'
import { hostKeyFingerprintOf } from './ssh-host-key-verifier'
import {
  entryMatchesCandidate,
  hostCandidatePasses,
  matchKnownHosts,
  type KnownHostsEntry
} from './ssh-known-hosts'
import {
  defaultKnownHostsFiles,
  HOST_KEY_SOURCE_READ_TIMEOUT_MS,
  loadKnownHostsEvidence,
  resolveKnownHostsFileList,
  resolveKnownHostsLookupHost
} from './ssh-known-hosts-source'

export type CurrentSshTrust = {
  files: readonly string[]
  changed: boolean
  pinsChanged: boolean
}

export type SystemSshHostKeyPolicy = {
  strict: boolean
  ask?: boolean
  forwardAgent?: boolean
  globalFiles?: readonly string[]
  refreshTrust: (signal?: AbortSignal, sessionFile?: string) => Promise<CurrentSshTrust | undefined>
  configFile?: string | null
  aliasClaimedByConfig?: boolean
  sessionFile?: string
  ephemeral?: boolean
  acceptNew?: boolean
  enrollment?: TrustEndpoint & {
    candidate: string
    storeFile: string
    secondaryFiles: string[]
    didStore: (fingerprint: string) => void
  }
  /** Scope shared logins to the trust seen on this attempt, including revocations. */
  knownHostsKey: string
}

type TrustEndpoint = { host: string; port: number }

/** Share the askpass directory where possible. Otherwise give the session its own files. */
export async function createSessionHostKeyFile(): Promise<{
  sessionKnownHostsFile: string
  dispose: () => Promise<void>
}> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-ssh-trust-'))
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
    const saved = await trustHostKey(
      { host: enrollment.host, port: enrollment.port, key: entry.key, keyType: entry.keyType },
      enrollment.storeFile,
      { onlyIfUnknown: true, signal: preparation }
    )
    if (saved) {
      enrollment.didStore(saved.fingerprint)
    }
  }).catch((error: unknown) => {
    if (!(error instanceof TrustDeadlineError)) {
      throw error
    }
    // OpenSSH already verified the key. Keep the private entry for this login only.
    console.warn('[ssh] Could not record the approved host key in time:', error)
  })
}

class TrustDeadlineError extends Error {}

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
      throw new TrustDeadlineError(
        'Host key verification failed: timed out accessing SSH trust sources.'
      )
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
  const resolved = selected ?? original?.resolved
  const user = resolved?.userKnownHostsFiles.length
    ? resolved.userKnownHostsFiles
    : defaultKnownHostsFiles()
  const global = selected?.globalKnownHostsFiles
  const [userFiles, selectedGlobalFiles] = await Promise.all([
    resolveKnownHostsFileList(user, { signal }),
    global?.length
      ? resolveKnownHostsFileList(global, { signal })
      : defaultGlobalFiles(sshPath, signal)
  ])
  // Read each file once, retaining the old client's complete set, including shared files.
  const previous = original?.resolved
  const originalFiles = previous
    ? [
        ...(previous.userKnownHostsFiles.join('\0') === user.join('\0')
          ? userFiles
          : await resolveKnownHostsFileList(previous.userKnownHostsFiles, { signal })),
        ...(previous.globalKnownHostsFiles.join('\0') === global?.join('\0')
          ? selectedGlobalFiles
          : await resolveKnownHostsFileList(previous.globalKnownHostsFiles, { signal }))
      ]
    : original
      ? defaultKnownHostsFiles()
      : []
  signal.throwIfAborted()
  const prior = new Set(originalFiles)
  const files = [...new Set([...userFiles, ...selectedGlobalFiles, ...prior])]
  const [before, added] = await Promise.all([
    loadKnownHostsEvidence([...prior]),
    loadKnownHostsEvidence(files.filter((path) => !prior.has(path)))
  ])
  signal.throwIfAborted()
  if (before.unreadableFileCount || added.unreadableFileCount) {
    throw new Error('Host key verification failed: could not read SSH trust sources.')
  }
  // Ephemeral runtimes and failed selected probes retain user entries as read-only inputs.
  const globalFiles = files.filter(
    (path) =>
      !selected ||
      original?.ephemeral ||
      !userFiles.includes(path) ||
      selectedGlobalFiles.includes(path)
  )
  return {
    files,
    userFiles,
    globalFiles,
    selectedGlobalFiles,
    before: before.entries,
    added: added.entries
  }
}

/** Compare only this endpoint. A new algorithm need not invalidate an exact pin. */
function projectedTrust(
  endpoint: TrustEndpoint,
  resolved: SshResolvedConfig | null,
  known: KnownHostsEntry[],
  pinned: ReturnType<typeof trustedHostKeysForEndpoint>,
  denied: string
) {
  const { port } = endpoint
  const { host, isHostKeyAlias } = resolveKnownHostsLookupHost(resolved, endpoint.host)
  const candidates = trustCandidates(endpoint, resolved)
  const entries = known.filter((entry) =>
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
    .update(denied)
    .digest('hex')
  return { entries, primary, knownPrimary, lines: denied + lines, key }
}

type TrustedRecords = ReturnType<typeof trustedHostKeysForEndpoint>

function deniedClientKeys(
  endpoint: TrustEndpoint,
  resolved: SshResolvedConfig | null,
  original: OriginalTrust,
  sources: Awaited<ReturnType<typeof readTrustFiles>>,
  records: TrustedRecords
): string {
  const { host, isHostKeyAlias } = resolveKnownHostsLookupHost(resolved, endpoint.host)
  const previous = resolveKnownHostsLookupHost(original.resolved, original.host)
  if (
    previous.host.toLowerCase() !== host.toLowerCase() ||
    original.port !== endpoint.port ||
    (endpoint.port !== 22 && previous.isHostKeyAlias !== isHostKeyAlias)
  ) {
    const before = trustCandidates(original, original.resolved)
    if (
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
  const denied = new Set<string>()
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
        denied.add(`${entry.keyType} ${entry.key.toString('base64')}`)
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
      denied.add(`${entry.keyType} ${entry.key.toString('base64')}`)
    }
  }
  return [...denied].map((key) => `@revoked ${names.join(',')} ${key}\n`).join('')
}

async function readTrust(
  endpoint: TrustEndpoint,
  selected: SshResolvedConfig | null,
  sshPath: string,
  signal: AbortSignal,
  storeFile: ReturnType<typeof boundSshHostKeyStoreFile>,
  original?: OriginalTrust
) {
  const resolved = selected ?? original?.resolved ?? null
  const { host } = resolveKnownHostsLookupHost(resolved, endpoint.host)
  const [sources, trusted] = await Promise.all([
    readTrustFiles(selected, sshPath, signal, original),
    storeFile ? loadTrustedHostKeys(storeFile) : { records: [], unreadable: true }
  ])
  signal.throwIfAborted()
  const denied = original
    ? deniedClientKeys(endpoint, resolved, original, sources, trusted.records)
    : ''
  const pinned = trustedHostKeysForEndpoint(trusted.records, host, endpoint.port)
  const view = projectedTrust(
    endpoint,
    resolved,
    [...sources.before, ...sources.added],
    pinned,
    denied
  )
  const known = view.entries.some((entry) => !entry.marker)
  if (trusted.unreadable && !known) {
    throw new Error('Host key verification failed: could not read the SSH host key store.')
  }
  return {
    ...view,
    host,
    // Never drop a veto if publication fails, even with another known_hosts entry.
    independent: known && !denied,
    files: sources.files,
    userFiles: sources.userFiles,
    globalFiles:
      sources.globalFiles.length > sources.selectedGlobalFiles.length
        ? sources.globalFiles
        : undefined,
    pins: pinned
      .map((record) => record.fingerprint)
      .sort()
      .join(','),
    unreadable: trusted.unreadable
  }
}

type TrustView = Awaited<ReturnType<typeof readTrust>>

/** Each revision has its own filename, so concurrent handshakes cannot replace each other's keys. */
async function publishPins(
  view: TrustView,
  sessionFile: string | undefined,
  signal: AbortSignal,
  deadline: AbortSignal,
  published: Set<string>
): Promise<string[]> {
  if (!view.lines) {
    return view.files
  }
  try {
    if (!sessionFile) {
      throw new Error('No private SSH session directory')
    }
    const file = join(dirname(sessionFile), createHash('sha256').update(view.lines).digest('hex'))
    if (!published.has(file)) {
      await withTrustDeadline(
        signal,
        () => writeFileDurable(durableWriteTempPath(file), file, view.lines, 0o600),
        deadline
      )
      published.add(file)
    }
    return [...view.files, file]
  } catch (error) {
    signal.throwIfAborted()
    if (!view.independent) {
      throw new Error('Host key verification failed: could not publish the saved host key.', {
        cause: error
      })
    }
    console.warn('[ssh] Could not publish the saved key. Requiring a known_hosts match:', error)
    return view.files
  }
}

export async function pinSystemSshHostKey(
  endpoint: TrustEndpoint,
  selected: SshResolvedConfig | null,
  sshPath: string,
  session: AbortSignal,
  original?: OriginalTrust
): Promise<SystemSshHostKeyPolicy> {
  const storeFile = boundSshHostKeyStoreFile()
  const read = (signal: AbortSignal) =>
    readTrust(endpoint, selected, sshPath, signal, storeFile, original)
  const [initial, siteMayRestrict] = await withTrustDeadline(session, (signal) =>
    Promise.all([read(signal), original?.configFile ? siteConfigMayRestrictHostKeys() : false])
  )
  const checks = [original?.resolved?.strictHostKeyChecking, selected?.strictHostKeyChecking]
  const strict =
    // Replaying the first client's "ask" could override "yes" on the selected client.
    !selected ||
    siteMayRestrict ||
    checks.some((mode) => mode === 'true' || mode === 'yes' || mode === 'always') ||
    initial.unreadable ||
    !!initial.pins ||
    initial.knownPrimary ||
    initial.entries.some((entry) => entry.marker === 'revoked')
  const published = new Set<string>()
  let expectedPins = initial.pins
  const policy: SystemSshHostKeyPolicy = {
    strict,
    ephemeral: original?.ephemeral,
    acceptNew: Boolean(original?.ephemeral && !strict),
    ask: !strict && checks.includes('ask'),
    globalFiles: initial.globalFiles,
    // Pool only under the same logical trust, independent of the temporary directory.
    knownHostsKey: strict
      ? createHash('sha256')
          .update(JSON.stringify([initial.files, initial.key, initial.pins]))
          .digest('hex')
      : randomUUID(),
    refreshTrust: async (operation, sessionFile) => {
      const signal = operation ? AbortSignal.any([session, operation]) : session
      const deadline = AbortSignal.timeout(HOST_KEY_SOURCE_READ_TIMEOUT_MS)
      const current = await withTrustDeadline(signal, read, deadline)
      const pinsChanged = current.pins !== expectedPins
      const changed =
        pinsChanged || current.key !== initial.key || current.unreadable !== initial.unreadable
      // An approval recorded by this session still has its exact private key file.
      if (!changed && !initial.lines) {
        return undefined
      }
      const files = await publishPins(current, sessionFile, signal, deadline, published)
      return { files, changed, pinsChanged }
    }
  }
  const { userFiles } = initial
  if (
    !strict &&
    storeFile &&
    (policy.ephemeral || (policy.ask && (!userFiles.length || userFiles[0] === '/dev/null')))
  ) {
    policy.enrollment = {
      host: initial.host,
      port: endpoint.port,
      candidate: initial.primary,
      storeFile,
      secondaryFiles: policy.ephemeral ? [] : userFiles.slice(1),
      didStore: (fingerprint) => {
        expectedPins = fingerprint
      }
    }
  }
  return policy
}
