/** Preserve the trust decision ssh2 would have made for a host handed off to OpenSSH. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { runSshG, type SshResolvedConfig } from '../config/ssh-g-config-resolution'
import { createCancelledConnectAttemptError } from '../connection/reconnect/ssh-connect-attempt-cancellation'
import {
  boundSshHostKeyStoreFile,
  loadTrustedHostKeys,
  trustedHostKeysForEndpoint
} from './ssh-host-key-store'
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
  globalFiles?: readonly string[]
  /** Scope shared logins to the trust seen on this attempt, including revocations. */
  knownHostsKey: string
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
  endpoint: { host: string; port: number },
  resolved: SshResolvedConfig | null,
  sshPath: string,
  signal: AbortSignal
): Promise<SystemSshHostKeyPolicy> {
  const deadline = AbortSignal.timeout(HOST_KEY_SOURCE_READ_TIMEOUT_MS)
  const preparation = AbortSignal.any([signal, deadline])
  try {
    preparation.throwIfAborted()
    return await waitForPromiseWithSignal(
      prepareHostKeys(endpoint, resolved, sshPath, preparation),
      preparation
    )
  } catch (error) {
    if (signal.aborted) {
      throw createCancelledConnectAttemptError()
    }
    if (deadline.aborted) {
      throw new Error('Host key verification failed: timed out reading SSH trust sources.')
    }
    throw error
  }
}

async function prepareHostKeys(
  endpoint: { host: string; port: number },
  resolved: SshResolvedConfig | null,
  sshPath: string,
  signal: AbortSignal
): Promise<SystemSshHostKeyPolicy> {
  const { port } = endpoint
  const { host, isHostKeyAlias } = resolveKnownHostsLookupHost(resolved, endpoint.host)
  const storeFile = boundSshHostKeyStoreFile()
  const [userFiles, globalFiles, trusted] = await Promise.all([
    resolveKnownHostsFileList(
      resolved?.userKnownHostsFiles.length
        ? resolved.userKnownHostsFiles
        : defaultKnownHostsFiles(),
      { signal }
    ),
    resolved?.globalKnownHostsFiles.length
      ? resolveKnownHostsFileList(resolved.globalKnownHostsFiles, { signal })
      : defaultGlobalFiles(sshPath, signal),
    loadTrustedHostKeys()
  ])
  signal.throwIfAborted()
  const evidence = await loadKnownHostsEvidence([...new Set([...userFiles, ...globalFiles])])
  signal.throwIfAborted()
  if (!storeFile || trusted.unreadable || evidence.unreadableFileCount) {
    throw new Error('Host key verification failed: could not read SSH trust sources.')
  }
  const pinned = trustedHostKeysForEndpoint(trusted.records, host, port)
  const candidates = hostCandidatePasses(host, port, isHostKeyAlias).flat()
  const entries = evidence.entries.filter((entry) =>
    candidates.some((candidate) => entryMatchesCandidate(entry, candidate))
  )
  const strict = pinned.length > 0 || entries.some((entry) => entry.marker !== 'cert-authority')
  const policy: SystemSshHostKeyPolicy = {
    strict,
    knownHostsKey: strict
      ? createHash('sha256')
          .update(JSON.stringify([candidates, entries]))
          .digest('hex')
      : randomUUID()
  }
  if (pinned.length === 0) {
    return policy
  }
  // A port-qualified pin would prevent OpenSSH from trying a valid bare-host key.
  const bare = candidates[1]
  const name =
    bare && entries.some((entry) => !entry.marker && entryMatchesCandidate(entry, bare))
      ? bare
      : candidates[0]
  const lines = pinned
    .filter(({ keyType, key }) => {
      const query = { host, port, keyType, key: Buffer.from(key, 'base64'), isHostKeyAlias }
      const outcome = matchKnownHosts(entries, query)
      return outcome === 'match' || outcome === 'unknown' || outcome === 'ca-only'
    })
    .map(({ keyType, key }) => `${name} ${keyType} ${key}\n`)
    .join('')
  if (!lines) {
    return policy
  }
  const directory = `${storeFile}.pins`
  const pinFile = join(directory, createHash('sha256').update(lines).digest('hex').slice(0, 32))
  await mkdir(directory, { recursive: true })
  signal.throwIfAborted()
  await writeFileDurable(durableWriteTempPath(pinFile), pinFile, lines, 0o600)
  return { ...policy, globalFiles: [...globalFiles, pinFile] }
}
