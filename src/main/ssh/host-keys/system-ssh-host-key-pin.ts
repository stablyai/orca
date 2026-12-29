/**
 * OpenSSH cannot read Orca's store. Project applicable keys into the login's private
 * directory, scope masters to the underlying trust, and recheck each possible new
 * handshake. Only an explicit target fingerprint approval may enroll a standard host.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import {
  runSshG,
  siteConfigMayRestrictHostKeys,
  type SshResolvedConfig
} from '../config/ssh-g-config-resolution'
import { createCancelledConnectAttemptError } from '../connection/reconnect/ssh-connect-attempt-cancellation'
import { boundSshHostKeyStoreFile, loadTrustedHostKeys, trustHostKey } from './ssh-host-key-store'
import { hostKeyFingerprintOf } from './ssh-host-key-verifier'
import { entryMatchesCandidate, requiresNativePortLookup } from './ssh-known-hosts'
import {
  projectClientTrust,
  type TrustEndpoint,
  type OriginalTrust
} from './system-ssh-client-trust'
import {
  defaultKnownHostsFiles,
  HOST_KEY_SOURCE_READ_TIMEOUT_MS,
  loadKnownHostsEvidence,
  readKnownHostsSnapshot,
  resolveKnownHostsFileList
} from './ssh-known-hosts-source'

export type CurrentSshTrust = {
  files: readonly string[]
  changed: boolean
  includeSessionFile?: boolean
  /** An independently verified provider was the only source for this login. */
  useNativeProvider?: boolean
}

export type SystemSshHostKeyPolicy = {
  strict: boolean
  ask?: boolean
  /** Only forward the concrete socket authorized by both client configurations. */
  forwardAgent?: string | false
  legacyAgentPath?: boolean
  /** Only the original sources and pins may grant access under strict checking. */
  knownHostsCommand?: string
  supportsKnownHostsCommand?: boolean
  legacyHostKeyAlias?: string
  globalFiles?: readonly string[]
  refreshTrust: (signal?: AbortSignal, sessionFile?: string) => Promise<CurrentSshTrust | undefined>
  configFile?: string | null
  aliasClaimedByConfig?: boolean
  sessionFile?: string
  ephemeral?: boolean
  acceptNew?: boolean
  nativeFirstContact?: {
    candidate: string
    automatic: boolean
    hasProvider: boolean
    remember: (fingerprint: string) => void
  }
  enrollment?: TrustEndpoint & {
    candidate: string
    storeFile: string
    secondaryFiles: string[]
    didStore: (fingerprint: string) => void
    verifySession: (
      file: string | undefined,
      signal: AbortSignal,
      nativeMatch?: string
    ) => Promise<void>
    canMatchNatively: boolean
  }
  /** Scope shared logins to the trust seen on this attempt, including revocations. */
  knownHostsKey: string
}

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

/** Observe native first contact only for a reusable POSIX login. A later file
 * change alone cannot tell us which key the master actually authenticated. */
export function observeNativeHostKey(policy: SystemSshHostKeyPolicy, sessionFile?: string) {
  const contact = policy?.nativeFirstContact
  if (!contact?.automatic || process.platform === 'win32') {
    return undefined
  }
  // Never override a configured trust provider. The probe can instead compare
  // the key reported by the client with the one it wrote in known_hosts.
  if (
    contact.hasProvider ||
    !policy.supportsKnownHostsCommand ||
    !sessionFile ||
    /[%$\r\n]/.test(sessionFile)
  ) {
    return { compareLogin: contact.remember }
  }
  const file = `${sessionFile}.${randomUUID()}`
  return {
    file,
    async finish(signal: AbortSignal) {
      const observation = await readFile(file, {
        encoding: 'utf8',
        signal: AbortSignal.any([signal, AbortSignal.timeout(HOST_KEY_SOURCE_READ_TIMEOUT_MS)])
      }).catch(() => undefined)
      signal.throwIfAborted()
      // Missing evidence leaves the original comparison in effect, so even a
      // single new known_hosts entry will prevent reuse.
      if (observation?.trim()) {
        contact.remember(observation.trim())
      }
    }
  }
}

/** Import only the exact key OpenSSH wrote after the user approved that fingerprint. */
export async function rememberApprovedHostKey(
  policy: SystemSshHostKeyPolicy,
  fingerprint: string,
  signal: AbortSignal
): Promise<void> {
  const { enrollment, sessionFile } = policy
  if (!enrollment) {
    policy.nativeFirstContact?.remember(fingerprint)
    return
  }
  if (!sessionFile) {
    return
  }
  let publishing = false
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
      {
        onlyIfUnknown: true,
        signal: preparation,
        onPublication: () => {
          publishing = true
        }
      }
    )
    if (saved) {
      enrollment.didStore(saved.fingerprint)
    }
  }).catch((error: unknown) => {
    if (!publishing || !(error instanceof TrustDeadlineError)) {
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
  selected: SshResolvedConfig,
  sshPath: string,
  signal: AbortSignal,
  original?: OriginalTrust
) {
  const user = selected.userKnownHostsFiles.length
    ? selected.userKnownHostsFiles
    : defaultKnownHostsFiles()
  const global = selected.globalKnownHostsFiles
  const [userFiles, selectedGlobalFiles] = await Promise.all([
    resolveKnownHostsFileList(user, { signal }),
    global.length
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
        ...(previous.globalKnownHostsFiles.join('\0') === global.join('\0')
          ? selectedGlobalFiles
          : await resolveKnownHostsFileList(previous.globalKnownHostsFiles, { signal }))
      ]
    : original
      ? defaultKnownHostsFiles()
      : []
  signal.throwIfAborted()
  const prior = new Set(originalFiles)
  const files = [...new Set([...userFiles, ...selectedGlobalFiles, ...prior])]
  const supplemental = files.filter((path) => !prior.has(path))
  const [before, added] = await Promise.all([
    readKnownHostsSnapshot([...prior]),
    readKnownHostsSnapshot(supplemental)
  ])
  signal.throwIfAborted()
  if (before.unreadableFileCount || added.unreadableFileCount) {
    throw new Error('Host key verification failed: could not read SSH trust sources.')
  }
  if (
    original?.bindImplicitAlias &&
    selected.port !== 22 &&
    [before, added].some(({ text }) =>
      requiresNativePortLookup(text, selected.hostname, selected.port)
    )
  ) {
    throw new Error(
      'Host key verification failed: this SSH client cannot preserve bare host or certificate checks. Use a client with KnownHostsCommand support.'
    )
  }
  // Ephemeral runtimes retain user entries as read-only inputs.
  const globalFiles = files.filter(
    (path) => original?.ephemeral || !userFiles.includes(path) || selectedGlobalFiles.includes(path)
  )
  return {
    files,
    originalFiles: [...prior],
    originalText: before.text,
    supplemental: supplemental.length > 0,
    revocations: added.revocations,
    userFiles,
    globalFiles,
    selectedGlobalFiles,
    before: before.entries,
    added: added.entries
  }
}

async function readTrust(
  endpoint: TrustEndpoint,
  selected: SshResolvedConfig,
  sshPath: string,
  signal: AbortSignal,
  storeFile: ReturnType<typeof boundSshHostKeyStoreFile>,
  original?: OriginalTrust
) {
  const [sources, trusted] = await Promise.all([
    readTrustFiles(selected, sshPath, signal, original),
    storeFile ? loadTrustedHostKeys(storeFile) : { records: [], unreadable: true }
  ])
  signal.throwIfAborted()
  const view = projectClientTrust(endpoint, selected, sources, trusted.records, original)
  const known = view.entries.some((entry) => !entry.marker)
  if (trusted.unreadable && !known) {
    throw new Error('Host key verification failed: could not read the SSH host key store.')
  }
  // A failed publication can fall back to the original files alone if
  // they independently identify this host and no supplemental revocation
  // would be lost. Never hand the live supplemental paths to this fallback.
  const fallback = view.snapshot
    ? !view.requiresRevocations &&
      view.entries.some((entry) => !entry.marker && sources.before.includes(entry))
      ? sources.originalFiles
      : undefined
    : known && !view.hasVeto
      ? sources.files
      : undefined
  return {
    ...view,
    fallback,
    files: view.snapshot ? [] : sources.files,
    userFiles: sources.userFiles,
    globalFiles:
      sources.globalFiles.length > sources.selectedGlobalFiles.length
        ? sources.globalFiles
        : undefined,
    pins: view.pinned
      .map((record) => record.fingerprint)
      .sort()
      .join(','),
    unreadable: trusted.unreadable
  }
}

type TrustView = Awaited<ReturnType<typeof readTrust>>

/** Allow only the key verified by this probe to extend the master's trust. */
function isApprovedAddition(initial: TrustView, current: TrustView, approved: string): boolean {
  const other = current.entries.filter(
    (line) =>
      line.marker ||
      !entryMatchesCandidate(line, initial.primary) ||
      hostKeyFingerprintOf(line.key) !== approved
  )
  return (
    !current.hasVeto &&
    other.length < current.entries.length &&
    isDeepStrictEqual(other, initial.entries)
  )
}

/** Each revision has its own filename, so concurrent handshakes cannot replace each other's keys. */
async function publishPins(
  view: TrustView,
  sessionFile: string | undefined,
  signal: AbortSignal,
  deadline: AbortSignal,
  published: Set<string>
): Promise<{ files: string[]; fallback?: boolean }> {
  if (!view.lines) {
    return { files: view.files }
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
    return { files: [...view.files, file] }
  } catch (error) {
    signal.throwIfAborted()
    if (!view.fallback) {
      throw new Error('Host key verification failed: could not publish the saved host key.', {
        cause: error
      })
    }
    console.warn('[ssh] Could not publish the saved key. Requiring a known_hosts match:', error)
    return { files: view.fallback, fallback: true }
  }
}

export async function pinSystemSshHostKey(
  endpoint: TrustEndpoint,
  selected: SshResolvedConfig,
  sshPath: string,
  session: AbortSignal,
  original?: OriginalTrust
): Promise<SystemSshHostKeyPolicy> {
  const storeFile = boundSshHostKeyStoreFile()
  // A picker -F suppresses the site configuration. Resolve its restrictions
  // before projecting any grants, and keep them for every subsequent refresh.
  const { initial, read, siteMayRestrict } = await withTrustDeadline(session, async (signal) => {
    const siteMayRestrict = original?.configFile ? await siteConfigMayRestrictHostKeys() : false
    signal.throwIfAborted()
    const admitted = original && { ...original, siteMayRestrict }
    const read = (operation: AbortSignal) =>
      readTrust(endpoint, selected, sshPath, operation, storeFile, admitted)
    return { initial: await read(signal), read, siteMayRestrict }
  })
  const checks = [original?.resolved?.strictHostKeyChecking, selected.strictHostKeyChecking]
  const strict =
    siteMayRestrict ||
    checks.some((mode) => mode === 'true' || mode === 'yes' || mode === 'always') ||
    initial.unreadable ||
    !!initial.pins ||
    initial.knownPrimary ||
    initial.hasVeto ||
    initial.entries.some((entry) => entry.marker === 'revoked')
  const published = new Set<string>()
  let expectedPins = initial.pins
  let nativeApproval: string | undefined
  let verifiedSession = false
  let verifiedByProvider = false
  // A snapshot replaces OpenSSH's writable user file. Repeating accept-new
  // against a fresh private file on each reconnect could accept a changed key.
  // Only the user's explicit fingerprint confirmation can create an Orca pin.
  const privateEnrollment =
    initial.snapshot && !original?.ephemeral && checks.includes('accept-new')
  const knownHostsCommand = original && selected.knownHostsCommand
  const policy: SystemSshHostKeyPolicy = {
    strict,
    knownHostsCommand,
    legacyHostKeyAlias: original?.bindImplicitAlias ? initial.primary : undefined,
    ephemeral: original?.ephemeral,
    acceptNew: Boolean(original?.ephemeral && !strict),
    ask: !strict && (checks.includes('ask') || privateEnrollment),
    globalFiles: initial.globalFiles,
    // Pool only under the same logical trust, independent of the temporary directory.
    knownHostsKey: strict
      ? createHash('sha256')
          .update(JSON.stringify([initial.files, initial.key, initial.pins, knownHostsCommand]))
          .digest('hex')
      : randomUUID(),
    refreshTrust: async (operation, sessionFile) => {
      const signal = operation ? AbortSignal.any([session, operation]) : session
      const deadline = AbortSignal.timeout(HOST_KEY_SOURCE_READ_TIMEOUT_MS)
      const current = await withTrustDeadline(signal, read, deadline)
      const changed =
        current.pins !== expectedPins ||
        (nativeApproval
          ? !isApprovedAddition(initial, current, nativeApproval)
          : current.key !== initial.key) ||
        current.unreadable !== initial.unreadable
      // A native enrollment can reuse its login, but a new handshake must verify the file.
      if (!changed && !current.lines && !current.snapshot && !nativeApproval && !verifiedSession) {
        return undefined
      }
      const { files, fallback } = await publishPins(
        current,
        sessionFile,
        signal,
        deadline,
        published
      )
      if (!strict && !changed && !expectedPins) {
        if (verifiedByProvider) {
          return { files, changed, useNativeProvider: true }
        }
        // End first contact without changing the policy that names the socket.
        // Future handshakes can read the private file, but not replace the key.
        if (sessionFile && verifiedSession) {
          return { files: [...files, sessionFile], changed }
        }
        if (sessionFile && current.snapshot && !fallback) {
          return { files, changed, includeSessionFile: true }
        }
      }
      return { files, changed }
    }
  }
  const { userFiles } = initial
  if (
    !strict &&
    storeFile &&
    (initial.snapshot || policy.ephemeral || !userFiles.length || userFiles[0] === '/dev/null')
  ) {
    policy.enrollment = {
      host: initial.host,
      port: endpoint.port,
      candidate: initial.primary,
      storeFile,
      secondaryFiles: policy.ephemeral || initial.snapshot ? [] : userFiles.slice(1),
      canMatchNatively: initial.entries.length > 0 || !!selected.knownHostsCommand,
      verifySession: async (file, operation, nativeMatch) => {
        const signal = AbortSignal.any([session, operation])
        signal.throwIfAborted()
        // OpenSSH may report successful authentication even when its attempt to
        // write known_hosts failed. A private entry and a durable pin are distinct.
        const evidence = file
          ? await withTrustDeadline(signal, () => loadKnownHostsEvidence([file]))
          : undefined
        const retained = evidence?.entries.filter((entry) =>
          entryMatchesCandidate(entry, initial.primary)
        )
        const fileMatch =
          nativeMatch &&
          initial.entries.some((entry) =>
            entry.marker === 'cert-authority'
              ? nativeMatch === 'certificate'
              : !entry.marker && hostKeyFingerprintOf(entry.key) === nativeMatch
          )
        const sessionMatch = retained?.length && retained.every((entry) => !entry.marker)
        verifiedByProvider = !!(nativeMatch && knownHostsCommand && !fileMatch && !sessionMatch)
        if (!expectedPins && !fileMatch && !verifiedByProvider && !sessionMatch) {
          throw new Error('Host key verification failed: SSH did not retain the session host key.')
        }
        verifiedSession = true
      },
      didStore: (fingerprint) => {
        expectedPins = fingerprint
      }
    }
  } else if (!strict && !policy.ephemeral && userFiles[0] && userFiles[0] !== '/dev/null') {
    policy.nativeFirstContact = {
      candidate: initial.primary,
      automatic: !policy.ask,
      hasProvider: !!(selected.knownHostsCommand || original?.resolved?.knownHostsCommand),
      remember: (fingerprint) => {
        // A matching bare-host fallback verifies the probe without writing a new key.
        if (
          !initial.entries.some(
            (entry) => !entry.marker && hostKeyFingerprintOf(entry.key) === fingerprint
          )
        ) {
          nativeApproval = fingerprint
        }
      }
    }
  }
  return policy
}
