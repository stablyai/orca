/** Hands Orca's stored host keys to system OpenSSH, which otherwise reads only known_hosts. */
import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import { boundSshHostKeyStoreFile, trustedHostKeysForEndpoint } from './ssh-host-key-store'
import { matchKnownHosts } from './ssh-known-hosts'
import { resolveKnownHostsFiles, resolveKnownHostsLookupHost } from './ssh-known-hosts-source'
import { readHostKeyTrustSources } from './ssh2-host-key-verification'

/** The global known_hosts files that make system OpenSSH enforce Orca's key, or null when Orca stored none. */
export async function pinSystemSshHostKey(
  endpoint: { host: string; port: number },
  resolved: SshResolvedConfig | null
): Promise<string[] | null> {
  const { port } = endpoint
  const { host, isHostKeyAlias } = resolveKnownHostsLookupHost(resolved, endpoint.host)
  const { knownHostsEvidence, trustedHostKeys } = await readHostKeyTrustSources(resolved, false)
  const pinned = trustedHostKeysForEndpoint(trustedHostKeys.records, host, port)
  const storeFile = boundSshHostKeyStoreFile()
  if (pinned.length === 0 || !storeFile) {
    return null
  }
  const name = port === 22 || isHostKeyAlias ? host : `[${host}]:${port}`
  const lines = pinned
    .filter(({ keyType, key }) => {
      const query = { host, port, keyType, key: Buffer.from(key, 'base64'), isHostKeyAlias }
      const outcome = matchKnownHosts(knownHostsEvidence.entries, query)
      // As on ssh2, a stale stored key must not override known_hosts.
      return outcome === 'match' || outcome === 'unknown' || outcome === 'ca-only'
    })
    .map(({ keyType, key }) => `${name} ${keyType} ${key}\n`)
    .join('')
  // Named by content so a shared connection opened under an older key is never reused.
  const directory = `${storeFile}.pins`
  const pinFile = join(directory, createHash('sha256').update(lines).digest('hex').slice(0, 32))
  await mkdir(directory, { recursive: true })
  await writeFileDurable(durableWriteTempPath(pinFile), pinFile, lines, 0o600)
  const globalFiles = resolved
    ? await resolveKnownHostsFiles({ ...resolved, userKnownHostsFiles: [] })
    : []
  return [...globalFiles, pinFile]
}
