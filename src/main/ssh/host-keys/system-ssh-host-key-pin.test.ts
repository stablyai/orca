import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as ssh2 from 'ssh2'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { createOpenSshPrivateKeyFixture } from '../authentication/testing/ssh-security-key-identity.test-fixture'
import { SshConnection } from '../connection/ssh-connection'
import { findSystemSsh } from '../system-transport/system-ssh-binary'
import { initSshHostKeyStoreFile, trustHostKey } from './ssh-host-key-store'

const realSsh = findSystemSsh()
const cleanups: (() => void)[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  cleanups.splice(0).forEach((cleanup) => cleanup())
})

function publicKeyBlob(privateKeyPath: string): Buffer {
  return Buffer.from(readFileSync(`${privateKeyPath}.pub`, 'utf8').split(' ')[1]!, 'base64')
}

/** Connects a post-quantum-first host whose ssh_config accepts any host key. */
async function connectPinnedTo(
  trusted: 'server-key' | 'other-key',
  knownHostsKey?: 'server-key' | 'other-key'
): Promise<string> {
  // The space covers macOS's "Application Support".
  const dir = mkdtempSync(join(tmpdir(), 'orca pin '))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  for (const name of ['server-key', 'other-key', 'client-key']) {
    execFileSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', join(dir, name), '-q'])
  }
  const postQuantumKey = join(dir, 'pq-key')
  writeFileSync(postQuantumKey, createOpenSshPrivateKeyFixture(['ssh-mldsa44-ed25519']), {
    mode: 0o600
  })

  const server = new ssh2.Server(
    { hostKeys: [readFileSync(join(dir, 'server-key'))] },
    (client) => {
      client.on('error', () => {})
      client.on('authentication', (ctx) =>
        ctx.method === 'publickey' ? ctx.accept() : ctx.reject(['publickey'])
      )
      client.on('session', (accept) => {
        accept().on('exec', (acceptExec) => {
          const stream = acceptExec()
          stream.write('ORCA-SYSTEM-SSH-OK\n')
          stream.exit(0)
          stream.end()
        })
      })
    }
  )
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  cleanups.push(() => server.close())
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected a TCP address')
  }
  const { port } = address

  initSshHostKeyStoreFile(join(dir, 'orca-data.json'))
  await trustHostKey({
    host: '127.0.0.1',
    port,
    keyType: 'ssh-ed25519',
    key: publicKeyBlob(join(dir, trusted))
  })
  const knownHosts = join(dir, 'known_hosts')
  if (knownHostsKey) {
    const key = publicKeyBlob(join(dir, knownHostsKey)).toString('base64')
    writeFileSync(knownHosts, `[127.0.0.1]:${port} ssh-ed25519 ${key}\n`)
  }
  const config = join(dir, 'ssh_config')
  writeFileSync(
    config,
    `Host pinned
  HostName 127.0.0.1
  Port ${port}
  User alice
  IdentityFile "${postQuantumKey}"
  IdentityFile "${join(dir, 'client-key')}"
  IdentitiesOnly yes
  StrictHostKeyChecking no
  UserKnownHostsFile "${knownHosts}"
`
  )
  const wrapper = join(dir, 'ssh-wrapper.sh')
  writeFileSync(wrapper, `#!/bin/sh\nexec "${realSsh}" -F "${config}" "$@"\n`, {
    mode: 0o700
  })
  vi.stubEnv('ORCA_SYSTEM_SSH_PATH', wrapper)
  vi.stubEnv('SSH_AUTH_SOCK', '')

  const target: SshTarget = {
    id: 'pinned',
    label: 'pinned',
    host: '127.0.0.1',
    port,
    username: 'alice',
    configHost: 'pinned',
    source: 'ssh-config',
    systemSshConnectionReuse: false
  }
  const connection = new SshConnection(target, { onStateChange: () => {} })
  cleanups.push(() => void connection.disconnect())
  return connection.connect().then(
    () => (connection.usesSystemSshTransport() ? 'system ssh connected' : 'ssh2 connected'),
    (error: Error) => error.message
  )
}

describe.skipIf(process.platform === 'win32' || !realSsh)(
  'a post-quantum host whose key only Orca stored',
  () => {
    it('connects through system ssh when the server still has that key', async () => {
      expect(await connectPinnedTo('server-key')).toBe('system ssh connected')
    })

    it('refuses a changed key that ssh_config would accept', async () => {
      expect(await connectPinnedTo('other-key')).toContain('Host key verification failed')
    })

    it('lets known_hosts overrule a stale stored key', async () => {
      expect(await connectPinnedTo('other-key', 'server-key')).toBe('system ssh connected')
      expect(await connectPinnedTo('server-key', 'other-key')).toContain(
        'Host key verification failed'
      )
    })
  }
)
