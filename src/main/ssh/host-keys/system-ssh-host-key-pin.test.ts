import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as ssh2 from 'ssh2'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import * as durable from '../../filesystem/durable-file-write'
import { parseSshGOutput } from '../config/ssh-g-config-resolution'
import { SshConnection } from '../connection/ssh-connection'
import { findSystemSsh } from '../system-transport/system-ssh-binary'
import { refreshSystemSshTrust } from '../system-transport/system-ssh-args'
import { startSystemSshPortForwardProcess } from '../system-transport/forwarding/system-ssh-forward-process'
import { waitForChannelClose } from '../system-transport/system-ssh-operation-lifecycle'
import { initSshHostKeyStoreFile, loadTrustedHostKeys, trustHostKey } from './ssh-host-key-store'
import { hostKeyFingerprintOf } from './ssh-host-key-verifier'
import * as knownHosts from './ssh-known-hosts-source'
import { pinSystemSshHostKey, rememberApprovedHostKey } from './system-ssh-host-key-pin'
import { startPinTestServer, type TestKey } from './system-ssh-host-key-pin.test-fixture'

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

it('cancels an operation blocked on live trust independently of its session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-live-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  initSshHostKeyStoreFile(join(dir, 'data.json'))
  const resolved = parseSshGOutput('userknownhostsfile none\nglobalknownhostsfile none')
  const session = new AbortController()
  const hostKeyPolicy = await pinSystemSshHostKey(
    { host: 'test', port: 22 },
    resolved,
    'ssh',
    session.signal
  )
  const blocked = Promise.withResolvers<string[]>()
  vi.spyOn(knownHosts, 'resolveKnownHostsFileList').mockReturnValueOnce(blocked.promise)
  const operation = new AbortController()
  try {
    const pending = refreshSystemSshTrust({ hostKeyPolicy }, operation.signal)
    operation.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  } finally {
    blocked.resolve([])
  }
  await expect(refreshSystemSshTrust({ hostKeyPolicy })).resolves.toEqual({ hostKeyPolicy })
})

it('does not store a session key that differs from the approved fingerprint', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-approval-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  initSshHostKeyStoreFile(join(dir, 'data.json'))
  const resolved = parseSshGOutput('userknownhostsfile none\nglobalknownhostsfile none')
  const signal = new AbortController().signal
  const policy = await pinSystemSshHostKey({ host: 'fixture', port: 22 }, resolved, 'ssh', signal)
  const key = () => ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 }).public
  const approved = hostKeyFingerprintOf(Buffer.from(key().split(' ')[1]!, 'base64'))
  const sessionFile = join(dir, 'session')
  writeFileSync(sessionFile, `fixture ${key()}\n`)
  await expect(
    rememberApprovedHostKey({ ...policy, sessionFile }, approved, signal)
  ).rejects.toThrow('Host key verification failed')
  expect((await loadTrustedHostKeys()).records).toEqual([])
})

it('requires independent known_hosts trust when pin publication times out', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-pins-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  initSshHostKeyStoreFile(join(dir, 'data.json'))
  const endpoint = { host: 'fixture', port: 22 }
  const pin = ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 }).public
  await trustHostKey({
    ...endpoint,
    keyType: 'ecdsa-sha2-nistp256',
    key: Buffer.from(pin.split(' ')[1]!, 'base64')
  })
  const known = join(dir, 'known_hosts')
  writeFileSync(known, `fixture ${ssh2.utils.generateKeyPairSync('ecdsa', { bits: 384 }).public}\n`)
  const resolved = parseSshGOutput(`userknownhostsfile ${known}\nglobalknownhostsfile none`)
  const deadline = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
  const blocked = Promise.withResolvers<void>()
  vi.spyOn(durable, 'writeFileDurable').mockImplementation(async () => {
    deadline.abort()
    await blocked.promise
  })
  try {
    const policy = await pinSystemSshHostKey(
      endpoint,
      resolved,
      'ssh',
      new AbortController().signal
    )
    expect(policy.strict).toBe(true)
    const live = await policy.refreshTrust(undefined, join(dir, 'session'))
    expect(live?.files).toEqual([known])
    expect(deadline.signal.aborted).toBe(true)
  } finally {
    blocked.resolve()
  }
})

async function connectPinnedTo(
  trusted: TestKey | null,
  options: {
    known?: TestKey | 'different-type'
    bare?: boolean
    userMaster?: 'configured' | 'unresolved'
    revoked?: 'configured' | 'default'
    confirm?: (prompt: string) => string | null
    initial?:
      | 'different-port'
      | 'pinned-port'
      | 'different-files'
      | 'no-globals'
      | 'user-revoked'
      | 'conflict'
      | 'same-key'
    pickerAlias?: boolean
    inaccessibleStore?: boolean
    disabledUserFile?: 'none' | '/dev/null /dev/null' | 'disabled-first'
    ephemeral?: boolean
    selectedProbe?: 'transient' | 'unavailable'
    fingerprintMd5?: boolean
    fidoFallback?: boolean
    readOnlyStore?: boolean
    rejectLogin?: boolean
    jumpApproval?: boolean
    updateTrust?: 'command' | 'transfer' | 'forward' | 'master' | 'alternate' | 'partial' | 'stored'
    forwardAgent?: 'socket' | 'yes'
    strict?: 'ask' | 'yes'
    cancelPassword?: boolean
  } = {}
): Promise<string> {
  // The space covers macOS's "Application Support".
  const dir = mkdtempSync(join(tmpdir(), 'orca pin '))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  vi.stubEnv('HOME', dir)
  vi.stubEnv('SSH_AUTH_SOCK', '')
  vi.stubEnv('ORCA_SSH_FORCE_SYSTEM_TRANSPORT', undefined)
  const { port, publicKey, postQuantumKey, fidoKey, observed } = await startPinTestServer(
    dir,
    options,
    cleanups
  )
  initSshHostKeyStoreFile(join(dir, 'orca-data.json'))
  if (options.readOnlyStore) {
    const profile = join(dir, 'read-only')
    mkdirSync(profile)
    cleanups.push(() => chmodSync(profile, 0o700))
    initSshHostKeyStoreFile(join(profile, 'data.json'))
  }
  if (options.inaccessibleStore) {
    writeFileSync(join(dir, 'ssh-host-keys.json'), '{"version":999,"hostKeys":[]}')
  }
  if (trusted) {
    await trustHostKey({
      host: options.pickerAlias ? 'my-alias' : '127.0.0.1',
      port: options.initial === 'pinned-port' ? 1 : port,
      keyType: 'ecdsa-sha2-nistp256',
      key: Buffer.from(publicKey(trusted), 'base64')
    })
  }
  const host = `[127.0.0.1]:${port}`
  if (options.updateTrust === 'partial') {
    const second = ssh2.utils.generateKeyPairSync('ecdsa', { bits: 384 }).public
    await trustHostKey({
      host: '127.0.0.1',
      port,
      keyType: 'ecdsa-sha2-nistp384',
      key: Buffer.from(second.split(' ')[1]!, 'base64')
    })
  }
  if (options.readOnlyStore) {
    chmodSync(join(dir, 'read-only'), 0o500)
  }
  const keyLine = (key: TestKey, name = host): string =>
    `${name} ecdsa-sha2-nistp256 ${publicKey(key)}\n`
  const knownHosts = join(dir, 'known_hosts')
  if (options.known === 'different-type') {
    writeFileSync(
      knownHosts,
      `${host} ${ssh2.utils.generateKeyPairSync('ecdsa', { bits: 384 }).public}\n`
    )
  } else if (options.known) {
    writeFileSync(knownHosts, keyLine(options.known, options.bare ? '127.0.0.1' : host))
  } else if (options.disabledUserFile === 'disabled-first') {
    writeFileSync(knownHosts, '')
  }
  const globalFile = join(dir, 'global keys')
  writeFileSync(globalFile, options.revoked ? `@revoked ${keyLine('server-key')}` : '')
  if (options.jumpApproval) {
    // Only the jump needs confirmation. The target is already verified via bare-host fallback.
    writeFileSync(globalFile, keyLine('server-key', '127.0.0.1'))
  }
  // macOS temp paths can exceed the Unix socket limit.
  const runtime = mkdtempSync('/tmp/orca-pin-')
  cleanups.push(() => rmSync(runtime, { recursive: true, force: true }))
  vi.stubEnv('XDG_RUNTIME_DIR', runtime)
  const socket = join(runtime, 'user')
  const agentSocket = join(runtime, 'agent')
  if (options.forwardAgent) {
    // Only the forwarding request matters. The fixture agent has no identities.
    const agent = createServer((socket) => socket.end())
    agent.listen(agentSocket)
    await once(agent, 'listening')
    cleanups.push(() => agent.close())
    vi.stubEnv('SSH_AUTH_SOCK', agentSocket)
  }
  const config = join(dir, 'ssh_config')
  const userFiles =
    options.disabledUserFile === 'disabled-first'
      ? `/dev/null "${knownHosts}"`
      : (options.disabledUserFile ?? `"${knownHosts}"`)
  writeFileSync(
    config,
    `Host pinned
  HostName 127.0.0.1
  Port ${port}
  User alice
  IdentityFile "${postQuantumKey}"
  ${options.fidoFallback ? `IdentityFile "${fidoKey}"` : ''}
  IdentityFile "${join(dir, 'client-key')}"
  IdentitiesOnly yes
  IdentityAgent ${options.forwardAgent ? agentSocket : 'none'}
  ForwardAgent ${options.forwardAgent === 'socket' ? agentSocket : (options.forwardAgent ?? 'no')}
  StrictHostKeyChecking ${options.strict ?? (options.confirm ? 'ask' : 'no')}
  FingerprintHash ${options.fingerprintMd5 ? 'md5' : 'sha256'}
  UserKnownHostsFile ${userFiles}
  HashKnownHosts yes
  GlobalKnownHostsFile "${globalFile}"
${options.userMaster ? `  ControlMaster auto\n  ControlPath ${socket}\n  ControlPersist 60` : ''}
`
  )
  const wrapper = join(dir, 'ssh-wrapper.sh')
  if (options.pickerAlias) {
    mkdirSync(join(dir, '.ssh'))
    writeFileSync(
      join(dir, '.ssh', 'config'),
      `Host pinned\n  HostKeyAlias my-alias\n  Include "${config}"\n`
    )
  }
  // Simulate a client whose host-specific -G fails but whose compiled defaults include our revocation.
  const noConfig =
    options.revoked === 'default' ||
    options.userMaster === 'unresolved' ||
    options.initial === 'user-revoked'
      ? `case "$*" in
  "-F none -G "*) exec "${realSsh}" -F "${config}" -G pinned ;;
  *-G*) exit 1 ;;
esac\n`
      : ''
  const transient = options.selectedProbe
    ? `if [ ! -e "${dir}/first" ]; then
  : > "${dir}/first"
elif [ ! -e "${dir}/failed" ] || [ "${options.selectedProbe}" = unavailable ]; then
  case "$*" in
    "-F none -G "*) exec "${realSsh}" -F "${config}" -G pinned ;;
    *-G*) : > "${dir}/failed"; exit 1 ;;
  esac
fi\n`
    : ''
  const otherFile = join(dir, 'original')
  let initialOptions = '-p 1'
  if (options.initial === 'different-files' || options.initial === 'user-revoked') {
    writeFileSync(otherFile, `@revoked ${keyLine('server-key')}`)
    const list = options.initial === 'different-files' ? 'Global' : 'User'
    initialOptions = `-o '${list}KnownHostsFile="${otherFile}"'`
  } else if (options.initial === 'no-globals') {
    initialOptions = '-o GlobalKnownHostsFile=none'
  } else if (options.initial === 'conflict' || options.initial === 'same-key') {
    writeFileSync(otherFile, keyLine(options.initial === 'conflict' ? 'other-key' : 'server-key'))
    initialOptions = `-o 'UserKnownHostsFile="${otherFile}"'`
  }
  const original = options.initial
    ? `if [ ! -e "${dir}/resolved" ]; then
  : > "${dir}/resolved"
  exec "${realSsh}" -F "${config}" ${initialOptions} "$@"
fi\n`
    : ''
  const jump = options.jumpApproval
    ? `if [ -n "$SSH_ASKPASS" ] && [ ! -e "${dir}/jump" ]; then
  : > "${dir}/jump"
  "$SSH_ASKPASS" "The authenticity of host 'jump (127.0.0.2)' can't be established.
ECDSA key fingerprint is SHA256:${'A'.repeat(43)}.
Are you sure you want to continue connecting (yes/no/[fingerprint])?" >/dev/null || exit 1
fi\n`
    : ''
  writeFileSync(
    wrapper,
    `#!/bin/sh
${original}${noConfig}${transient}${jump}if [ "$1" = "-F" ]; then exec "${realSsh}" "$@"; fi
exec "${realSsh}" -F "${config}" "$@"\n`,
    {
      mode: 0o700
    }
  )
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
    owner: options.ephemeral ? { type: 'on-demand-runtime', runtimeId: 'test' } : undefined,
    host: '127.0.0.1',
    port,
    username: 'alice',
    configHost: 'pinned',
    source: 'ssh-config',
    identityFile: postQuantumKey,
    systemSshConnectionReuse: Boolean(options.userMaster || options.updateTrust === 'master')
  }
  let cancelledPassword = false
  const connection = new SshConnection(target, {
    onStateChange: () => {},
    onCredentialRequest: options.confirm
      ? async (_, kind, detail, echo) => {
          if (kind === 'password') {
            cancelledPassword = true
          }
          return kind === 'keyboard-interactive' && echo ? options.confirm!(detail) : null
        }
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
  if (options.forwardAgent) {
    expect(observed.forwarded).toBe(options.forwardAgent === 'yes')
  }
  if (options.updateTrust && result === 'system ssh connected') {
    // The existing master stays authenticated. Any new handshake must see the new key.
    const run = async (): Promise<void> => {
      if (options.updateTrust === 'transfer') {
        return connection.writeBuffer('/fixture', Buffer.from('fixture'))
      }
      if (options.updateTrust === 'forward') {
        const forward = await startSystemSshPortForwardProcess(
          target,
          0,
          '127.0.0.1',
          port,
          connection.getSystemSshBuildArgsOptions()
        )
        try {
          await forward.waitForStartup()
        } finally {
          await forward.close()
        }
        return
      }
      const channel = await connection.execWithClosedStdin('echo ok')
      await waitForChannelClose(channel, 'fixture')
    }
    if (options.updateTrust === 'stored') {
      // This session's own enrollment must not invalidate its approval.
      await run()
      expect((await loadTrustedHostKeys()).records[0]?.key).toBe(publicKey('server-key'))
      await trustHostKey({
        host: '127.0.0.1',
        port,
        keyType: 'ecdsa-sha2-nistp256',
        key: Buffer.from(publicKey('other-key'), 'base64')
      })
      await expect(run()).rejects.toThrow('Host key verification failed')
      expect(observed.logins).toBe(2)
      return result
    }
    if (options.updateTrust === 'alternate' || options.updateTrust === 'partial') {
      writeFileSync(
        knownHosts,
        `${host} ${ssh2.utils.generateKeyPairSync('ecdsa', { bits: 384 }).public}\n`
      )
      await run()
      expect(observed.logins).toBe(2)
      return result
    }
    writeFileSync(knownHosts, keyLine('other-key'))
    if (options.updateTrust === 'master') {
      const master = connection.sharedLoginSocketPath()!
      cleanups.push(() => {
        if (existsSync(master)) {
          execFileSync(realSsh!, ['-F', config, '-S', master, '-O', 'exit', 'pinned'], {
            stdio: 'ignore'
          })
        }
      })
      await run()
    } else {
      await expect(run()).rejects.toThrow('Host key verification failed')
    }
    expect(observed.logins).toBe(1)
  }
  if (options.ephemeral && !options.known) {
    expect(existsSync(knownHosts)).toBe(false)
  }
  if ((options.disabledUserFile || options.ephemeral) && result === 'system ssh connected') {
    const channel = await connection.execWithClosedStdin('echo ORCA-SYSTEM-SSH-OK')
    let output = ''
    channel.on('data', (data: Buffer) => {
      output += data.toString()
    })
    await once(channel, 'close')
    expect(output).toContain('ORCA-SYSTEM-SSH-OK')
    const file = connection.getSystemSshBuildArgsOptions().hostKeyPolicy?.sessionFile
    await connection.disconnect()
    if (options.ephemeral && !options.confirm) {
      expect(file).toBeDefined()
      await vi.waitFor(() => expect(existsSync(file!)).toBe(false))
    }
    if (options.ephemeral || options.readOnlyStore || options.jumpApproval) {
      expect((await loadTrustedHostKeys()).records).toEqual([])
    } else {
      // No master or prompt can satisfy this second login. It needs the approved key.
      const next = new SshConnection(target, { onStateChange: () => {} })
      cleanups.push(() => void next.disconnect())
      await next.connect()
      expect(next.usesSystemSshTransport()).toBe(true)
    }
  } else if (options.rejectLogin || options.cancelPassword) {
    expect(cancelledPassword).toBe(Boolean(options.cancelPassword))
    expect((await loadTrustedHostKeys()).records.map((record) => record.key)).toEqual([
      publicKey('server-key')
    ])
  } else if (options.disabledUserFile) {
    expect((await loadTrustedHostKeys()).records).toEqual([])
  }
  return result
}

describe.skipIf(process.platform === 'win32' || !realSsh)(
  'host verification on a post-quantum identity handoff',
  () => {
    it('connects through system ssh when the server still has that key', async () => {
      expect(await connectPinnedTo('server-key')).toBe('system ssh connected')
    })

    it.each(['command', 'transfer', 'forward', 'master'] as const)(
      'honors live known_hosts changes for a %s',
      async (updateTrust) => {
        expect(await connectPinnedTo('server-key', { updateTrust })).toBe('system ssh connected')
      }
    )

    it('keeps a valid pin when only another key type was added during the session', async () => {
      expect(await connectPinnedTo('server-key', { updateTrust: 'alternate' })).toBe(
        'system ssh connected'
      )
    })

    it('rejects a live known_hosts change after unpinned first contact under no', async () => {
      expect(await connectPinnedTo(null, { updateTrust: 'command' })).toBe('system ssh connected')
    })

    it('honors a replacement pin after this session approved first contact', async () => {
      expect(
        await connectPinnedTo(null, {
          updateTrust: 'stored',
          disabledUserFile: 'none',
          confirm: () => 'yes'
        })
      ).toBe('system ssh connected')
    })

    it('retains a second valid pin when the other key type changes', async () => {
      expect(await connectPinnedTo('server-key', { updateTrust: 'partial' })).toBe(
        'system ssh connected'
      )
    })

    it('stops when the selected client would override an original known_hosts mismatch', async () => {
      expect(await connectPinnedTo(null, { initial: 'conflict', known: 'server-key' })).toContain(
        'Host key verification failed'
      )
      expect(await connectPinnedTo(null, { initial: 'same-key', known: 'server-key' })).toBe(
        'system ssh connected'
      )
    })

    it.each(['socket', 'yes'] as const)(
      'keeps the existing agent forwarding grant for ForwardAgent %s',
      async (forwardAgent) => {
        expect(await connectPinnedTo('server-key', { forwardAgent })).toBe('system ssh connected')
      }
    )

    it('accepts unattended first contact only for an ephemeral runtime', async () => {
      expect(await connectPinnedTo(null, { strict: 'ask' })).toContain(
        'Host key verification failed'
      )
      expect(await connectPinnedTo(null, { strict: 'ask', ephemeral: true })).toBe(
        'system ssh connected'
      )
    })

    it('recovers a transient ephemeral probe failure without overriding unknown policy', async () => {
      const ephemeral = { ephemeral: true, strict: 'ask' } as const
      expect(await connectPinnedTo(null, { ...ephemeral, selectedProbe: 'unavailable' })).toContain(
        'Host key verification failed'
      )
      expect(await connectPinnedTo(null, { ...ephemeral, selectedProbe: 'transient' })).toBe(
        'system ssh connected'
      )
    })

    it('keeps strict policy, changed keys and revocations binding on ephemeral runtimes', async () => {
      const ephemeral = { ephemeral: true, strict: 'ask' } as const
      expect(await connectPinnedTo(null, { ...ephemeral, strict: 'yes' })).toContain(
        'Host key verification failed'
      )
      expect(await connectPinnedTo(null, { ...ephemeral, known: 'other-key' })).toContain(
        'Host key verification failed'
      )
      expect(await connectPinnedTo('other-key', ephemeral)).toContain(
        'Host key verification failed'
      )
      expect(await connectPinnedTo(null, { ...ephemeral, revoked: 'configured' })).toContain(
        'Host key verification failed'
      )
    })

    it('keeps an approved key when the later password prompt is cancelled', async () => {
      expect(
        await connectPinnedTo(null, {
          disabledUserFile: 'none',
          cancelPassword: true,
          confirm: () => 'yes'
        })
      ).toMatch(/cancel/i)
    })

    it('honors a matching pin alongside a different known key type', async () => {
      expect(await connectPinnedTo('server-key', { known: 'different-type' })).toBe(
        'system ssh connected'
      )
    })

    it('uses a matching known_hosts key with a read-only profile', async () => {
      expect(
        await connectPinnedTo('server-key', { known: 'server-key', readOnlyStore: true })
      ).toBe('system ssh connected')
    })

    it('enforces store-only pins even with a read-only profile', async () => {
      expect(await connectPinnedTo('other-key', { readOnlyStore: true })).toContain(
        'Host key verification failed'
      )
      expect(await connectPinnedTo('server-key', { readOnlyStore: true })).toBe(
        'system ssh connected'
      )
      expect(
        await connectPinnedTo('server-key', { known: 'different-type', readOnlyStore: true })
      ).toBe('system ssh connected')
    })

    it('does not import a jump host confirmation for an independently trusted target', async () => {
      const prompts: string[] = []
      expect(
        await connectPinnedTo(null, {
          disabledUserFile: 'none',
          jumpApproval: true,
          confirm: (prompt) => {
            prompts.push(prompt)
            return 'yes'
          }
        })
      ).toBe('system ssh connected')
      expect(prompts).toHaveLength(1)
      expect(prompts[0]).toContain('jump')
    })

    it.skipIf(process.getuid?.() === 0)(
      'keeps verified commands usable in a read-only profile',
      async () => {
        expect(
          await connectPinnedTo(null, {
            disabledUserFile: 'none',
            readOnlyStore: true,
            confirm: () => 'yes'
          })
        ).toBe('system ssh connected')
      }
    )

    it('retains an approved host key even if user authentication subsequently fails', async () => {
      expect(
        await connectPinnedTo(null, {
          disabledUserFile: 'none',
          rejectLogin: true,
          confirm: () => 'yes'
        })
      ).toContain('Permission denied')
    })

    it('keeps ephemeral approvals out of writable user files', async () => {
      expect(await connectPinnedTo(null, { ephemeral: true, confirm: () => 'yes' })).toBe(
        'system ssh connected'
      )
    })

    it('refuses a changed key that ssh_config would accept', async () => {
      expect(await connectPinnedTo('other-key')).toContain('Host key verification failed')
    })

    it('checks the port used by the selected SSH client', async () => {
      expect(await connectPinnedTo('other-key', { initial: 'different-port' })).toContain(
        'Host key verification failed'
      )
    })

    it('never drops the original trust identity or revocations when changing clients', async () => {
      expect(await connectPinnedTo('other-key', { initial: 'pinned-port' })).toContain(
        'Host key verification failed'
      )
      expect(await connectPinnedTo('server-key', { initial: 'different-files' })).toContain(
        'Host key verification failed'
      )
    })

    it('carries the picker config and its HostKeyAlias through the handoff', async () => {
      expect(await connectPinnedTo('other-key', { pickerAlias: true })).toContain(
        'Host key verification failed'
      )
      expect(await connectPinnedTo('server-key', { pickerAlias: true })).toBe(
        'system ssh connected'
      )
      expect(
        await connectPinnedTo(null, {
          pickerAlias: true,
          disabledUserFile: 'none',
          confirm: () => 'yes'
        })
      ).toBe('system ssh connected')
    })

    it('keeps the first identity on the verified handoff with a FIDO fallback', async () => {
      expect(await connectPinnedTo('other-key', { fidoFallback: true })).toContain(
        'Host key verification failed'
      )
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

    it('treats a different bare key as first contact on an unpinned port', async () => {
      expect(
        await connectPinnedTo(null, { known: 'other-key', bare: true, confirm: () => 'yes' })
      ).toBe('system ssh connected')
    })

    it('can verify against known_hosts alone when the store is withheld', async () => {
      expect(await connectPinnedTo(null, { known: 'server-key', inaccessibleStore: true })).toBe(
        'system ssh connected'
      )
      expect(
        await connectPinnedTo(null, { known: 'other-key', inaccessibleStore: true })
      ).toContain('Host key verification failed')
    })

    it('uses SHA256 for the first-contact decision even under FingerprintHash md5', async () => {
      expect(
        await connectPinnedTo(null, {
          fingerprintMd5: true,
          confirm: (prompt) => (prompt.includes('SHA256:') ? 'yes' : 'no')
        })
      ).toBe('system ssh connected')
    })

    it.each(['none', '/dev/null /dev/null', 'disabled-first'] as const)(
      'retains an approved key across exec and reconnect with UserKnownHostsFile %s',
      async (disabledUserFile) => {
        expect(await connectPinnedTo(null, { disabledUserFile, confirm: () => 'yes' })).toBe(
          'system ssh connected'
        )
      }
    )

    it('does not persist refused or ephemeral first contact', async () => {
      expect(
        await connectPinnedTo(null, { disabledUserFile: 'none', confirm: () => 'no' })
      ).toContain('Host key verification failed')
      expect(
        await connectPinnedTo(null, {
          disabledUserFile: 'none',
          ephemeral: true,
          confirm: () => 'yes'
        })
      ).toBe('system ssh connected')
    })

    it('retains the original user revocation when the selected probe fails', async () => {
      expect(
        await connectPinnedTo('server-key', { known: 'server-key', initial: 'user-revoked' })
      ).toContain('Host key verification failed')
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
      expect(
        await connectPinnedTo('server-key', { initial: 'no-globals', revoked: 'default' })
      ).toContain('Host key verification failed')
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
