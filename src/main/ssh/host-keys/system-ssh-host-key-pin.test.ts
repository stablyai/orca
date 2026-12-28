import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as ssh2 from 'ssh2'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { createOpenSshPrivateKeyFixture } from '../authentication/testing/ssh-security-key-identity.test-fixture'
import { parseSshGOutput } from '../config/ssh-g-config-resolution'
import { SshConnection } from '../connection/ssh-connection'
import { findSystemSsh } from '../system-transport/system-ssh-binary'
import { initSshHostKeyStoreFile, trustHostKey } from './ssh-host-key-store'
import * as knownHosts from './ssh-known-hosts-source'
import { pinSystemSshHostKey } from './system-ssh-host-key-pin'

const realSsh = findSystemSsh()
const cleanups: (() => void)[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  while (cleanups.length) {
    cleanups.pop()!()
  }
})

it('fails closed on disconnect or timeout while resolving global known_hosts paths', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-pins-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  initSshHostKeyStoreFile(join(dir, 'data.json'))
  const resolved = parseSshGOutput('userknownhostsfile none\nglobalknownhostsfile offline second')
  const blocked = Promise.withResolvers<string[]>()
  const deadline = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
  vi.spyOn(knownHosts, 'resolveKnownHostsFileList').mockImplementation(async (paths) =>
    paths.includes('offline') ? blocked.promise : []
  )
  const prepare = (signal: AbortSignal) =>
    pinSystemSshHostKey({ host: 'test', port: 22 }, resolved, 'ssh', signal)
  try {
    const attempt = new AbortController()
    const cancelled = prepare(attempt.signal)
    attempt.abort()
    await expect(cancelled).rejects.toThrow('SSH connection attempt was cancelled')
    const timedOut = prepare(new AbortController().signal)
    deadline.abort()
    await expect(timedOut).rejects.toThrow('Host key verification failed')
  } finally {
    blocked.resolve([])
  }
})

function publicKeyBlob(privateKeyPath: string): Buffer {
  return Buffer.from(readFileSync(`${privateKeyPath}.pub`, 'utf8').split(' ')[1]!, 'base64')
}

type TestKey = 'server-key' | 'other-key'

async function connectPinnedTo(
  trusted: TestKey | null,
  options: {
    known?: TestKey
    bare?: boolean
    userMaster?: 'configured' | 'unresolved'
    revoked?: 'configured' | 'default'
    confirm?: (prompt: string) => string | null
  } = {}
): Promise<string> {
  // The space covers macOS's "Application Support".
  const dir = mkdtempSync(join(tmpdir(), 'orca pin '))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  vi.stubEnv('HOME', dir)
  vi.stubEnv('SSH_AUTH_SOCK', '')
  vi.stubEnv('ORCA_SSH_FORCE_SYSTEM_TRANSPORT', undefined)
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
  if (trusted) {
    await trustHostKey({
      host: '127.0.0.1',
      port,
      keyType: 'ssh-ed25519',
      key: publicKeyBlob(join(dir, trusted))
    })
  }
  const host = `[127.0.0.1]:${port}`
  const keyLine = (key: TestKey, name = host): string =>
    `${name} ssh-ed25519 ${publicKeyBlob(join(dir, key)).toString('base64')}\n`
  const knownHosts = join(dir, 'known_hosts')
  if (options.known) {
    writeFileSync(knownHosts, keyLine(options.known, options.bare ? '127.0.0.1' : host))
  }
  const globalFile = join(dir, 'global keys')
  writeFileSync(globalFile, options.revoked ? `@revoked ${keyLine('server-key')}` : '')
  // macOS temp paths can exceed the Unix socket limit.
  const runtime = mkdtempSync('/tmp/orca-pin-')
  cleanups.push(() => rmSync(runtime, { recursive: true, force: true }))
  vi.stubEnv('XDG_RUNTIME_DIR', runtime)
  const socket = join(runtime, 'user')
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
  IdentityAgent none
  StrictHostKeyChecking ${options.confirm ? 'ask' : 'no'}
  UserKnownHostsFile "${knownHosts}"
  GlobalKnownHostsFile "${globalFile}"
${options.userMaster ? `  ControlMaster auto\n  ControlPath ${socket}\n  ControlPersist 60` : ''}
`
  )
  const wrapper = join(dir, 'ssh-wrapper.sh')
  // Simulate a client whose host-specific -G fails but whose compiled defaults include our revocation.
  const noConfig =
    options.revoked === 'default' || options.userMaster === 'unresolved'
      ? `case "$*" in
  "-F none -G "*) exec "${realSsh}" -F "${config}" -G pinned ;;
  *-G*) exit 1 ;;
esac\n`
      : ''
  writeFileSync(wrapper, `#!/bin/sh\n${noConfig}exec "${realSsh}" -F "${config}" "$@"\n`, {
    mode: 0o700
  })
  vi.stubEnv('ORCA_SYSTEM_SSH_PATH', wrapper)
  if (options.userMaster) {
    const otherTrust = join(dir, 'master')
    writeFileSync(otherTrust, keyLine('server-key'))
    const master = spawn(
      realSsh!,
      [
        '-F',
        config,
        '-M',
        '-N',
        '-o',
        'ControlPersist=no',
        '-o',
        'StrictHostKeyChecking=yes',
        '-o',
        `UserKnownHostsFile="${otherTrust}"`,
        'pinned'
      ],
      { stdio: 'ignore' }
    )
    cleanups.push(() => void master.kill())
    await vi.waitFor(() => expect(existsSync(socket)).toBe(true), { timeout: 10_000 })
  }

  const target: SshTarget = {
    id: 'pinned',
    label: 'pinned',
    host: '127.0.0.1',
    port,
    username: 'alice',
    configHost: 'pinned',
    source: 'ssh-config',
    identityFile: postQuantumKey,
    systemSshConnectionReuse: Boolean(options.userMaster)
  }
  const connection = new SshConnection(target, {
    onStateChange: () => {},
    onCredentialRequest: options.confirm
      ? async (_, kind, detail, echo) =>
          kind === 'keyboard-interactive' && echo ? options.confirm!(detail) : null
      : undefined
  })
  cleanups.push(() => void connection.disconnect())
  const result = await connection.connect().then(
    () => (connection.usesSystemSshTransport() ? 'system ssh connected' : 'ssh2 connected'),
    (error: Error) => error.message
  )
  if (options.userMaster) {
    execFileSync(realSsh!, ['-F', config, '-O', 'check', 'pinned'], { stdio: 'ignore' })
  }
  return result
}

describe.skipIf(process.platform === 'win32' || !realSsh)(
  'host verification on a post-quantum identity handoff',
  () => {
    it('connects through system ssh when the server still has that key', async () => {
      expect(await connectPinnedTo('server-key')).toBe('system ssh connected')
    })

    it('refuses a changed key that ssh_config would accept', async () => {
      expect(await connectPinnedTo('other-key')).toContain('Host key verification failed')
    })

    it('lets known_hosts overrule a stale stored key', async () => {
      expect(await connectPinnedTo('other-key', { known: 'server-key' })).toBe(
        'system ssh connected'
      )
      expect(await connectPinnedTo('server-key', { known: 'other-key' })).toContain(
        'Host key verification failed'
      )
    })

    it('refuses a conflicting pin even with an authenticated user master', async () => {
      expect(await connectPinnedTo('other-key', { userMaster: 'configured' })).toContain(
        'Host key verification failed'
      )
    })

    it('also refuses a user master when the unresolved alias cannot have an Orca socket', async () => {
      expect(await connectPinnedTo('other-key', { userMaster: 'unresolved' })).toContain(
        'Host key verification failed'
      )
    })

    it('refuses a changed known_hosts key without an Orca pin, even under no', async () => {
      expect(await connectPinnedTo(null, { known: 'other-key' })).toContain(
        'Host key verification failed'
      )
    })

    it('accepts a valid bare-host fallback before a stale port-specific pin', async () => {
      expect(await connectPinnedTo('other-key', { known: 'server-key', bare: true })).toBe(
        'system ssh connected'
      )
    })

    it('never accepts a globally revoked pin', async () => {
      expect(await connectPinnedTo('server-key', { revoked: 'configured' })).toContain(
        'Host key verification failed'
      )
    })

    it('preserves global revocations when the target ssh -G fails', async () => {
      expect(await connectPinnedTo('server-key', { revoked: 'default' })).toContain(
        'Host key verification failed'
      )
    })

    it('asks for a host fingerprint decision on first contact and honors refusal', async () => {
      const confirm = (prompt: string): string =>
        prompt.includes('127.0.0.1') && prompt.includes('SHA256:') ? 'yes' : 'no'
      expect(await connectPinnedTo(null, { confirm })).toBe('system ssh connected')
      expect(await connectPinnedTo(null, { confirm: () => 'no' })).toContain(
        'Host key verification failed'
      )
      expect(await connectPinnedTo(null, { confirm: () => 'y\nes' })).toContain(
        'Host key verification failed'
      )
    })
  }
)
