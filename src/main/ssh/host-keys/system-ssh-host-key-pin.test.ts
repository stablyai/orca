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
import { SshConnection } from '../connection/ssh-connection'
import { SharedLoginPortForwardProvider } from '../port-forwarding/system-ssh-port-forward-provider'
import { findSystemSsh } from '../system-transport/system-ssh-binary'
import { startSystemSshDynamicForwardProcess } from '../system-transport/forwarding/system-ssh-dynamic-forward-process'
import { startSystemSshPortForwardProcess } from '../system-transport/forwarding/system-ssh-forward-process'
import { waitForChannelClose } from '../system-transport/system-ssh-operation-lifecycle'
import { initSshHostKeyStoreFile, loadTrustedHostKeys, trustHostKey } from './ssh-host-key-store'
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

async function connectPinnedTo(
  trusted: TestKey | null,
  options: {
    known?: TestKey | 'different-type'
    selectedAuthority?: boolean
    bare?: boolean
    configuredForward?: boolean
    userMaster?: 'configured' | 'unresolved'
    revoked?: 'configured' | 'default'
    confirm?: (prompt: string) => string | null
    initial?:
      | 'different-port'
      | 'pinned-port'
      | 'different-files'
      | 'no-globals'
      | 'ask-original'
      | 'user-revoked'
      | 'conflict'
      | 'same-key'
      | 'empty-user'
      | 'bare-server'
      | 'bare-other'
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
    strict?: 'ask' | 'yes' | 'no' | 'accept-new'
    revokedByCommand?: boolean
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
    const line = keyLine(options.known, options.bare ? '127.0.0.1' : host)
    writeFileSync(knownHosts, options.selectedAuthority ? `@cert-authority ${line}` : line)
  } else if (options.disabledUserFile === 'disabled-first') {
    writeFileSync(knownHosts, '')
  }
  const globalFile = join(dir, 'global keys')
  const commandFile = join(dir, 'command-keys')
  if (options.revokedByCommand) {
    writeFileSync(commandFile, `@revoked ${keyLine('server-key')}`)
  }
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
  ${options.revokedByCommand ? `KnownHostsCommand /bin/cat "${commandFile}"` : ''}
  FingerprintHash ${options.fingerprintMd5 ? 'md5' : 'sha256'}
  UserKnownHostsFile ${userFiles}
  HashKnownHosts yes
  ${options.configuredForward ? `LocalForward 127.0.0.1:${port} 127.0.0.1:22\n  ExitOnForwardFailure yes` : ''}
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
    options.initial === 'ask-original' ||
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
  } else if (options.initial === 'ask-original') {
    initialOptions = '-o StrictHostKeyChecking=ask'
  } else if (options.initial === 'empty-user') {
    initialOptions = '-o UserKnownHostsFile=none'
  } else if (options.initial === 'bare-server' || options.initial === 'bare-other') {
    writeFileSync(
      otherFile,
      keyLine(options.initial === 'bare-server' ? 'server-key' : 'other-key', '127.0.0.1')
    )
    initialOptions = `-o 'UserKnownHostsFile="${otherFile}"'`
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
  if (options.configuredForward && result === 'system ssh connected') {
    // ClearAllForwardings would clear our own listener too. A stand-alone
    // process must refuse if it cannot start just the requested listener.
    const login = connection.getSystemSshBuildArgsOptions()
    await expect(
      startSystemSshDynamicForwardProcess(target, login).then((f) => f.close())
    ).rejects.toThrow('Cannot isolate')
    await expect(
      startSystemSshPortForwardProcess(target, 0, '127.0.0.1', port, login).then((f) => f.close())
    ).rejects.toThrow('Cannot isolate')
  }
  if (options.updateTrust && result === 'system ssh connected') {
    // Do not tear down running channels, or admit new work under retired trust.
    const run = async (): Promise<void> => {
      if (options.updateTrust === 'transfer') {
        return connection.writeBuffer('/fixture', Buffer.from('fixture'))
      }
      if (options.updateTrust === 'forward') {
        const forward = await new SharedLoginPortForwardProvider().start(connection, {
          id: 'fixture',
          connectionId: target.id,
          localHost: '127.0.0.1',
          localPort: 0,
          remoteHost: '127.0.0.1',
          remotePort: port
        })
        await forward.close()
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
    const active = options.updateTrust === 'master' ? await connection.exec('hold-channel') : null
    if (active) {
      const master = connection.sharedLoginSocketPath()!
      cleanups.push(() => {
        if (existsSync(master)) {
          execFileSync(realSsh!, ['-F', config, '-S', master, '-O', 'exit', 'pinned'], {
            stdio: 'ignore'
          })
        }
      })
      expect((await once(active, 'data'))[0].toString()).toBe('ready')
      expect(observed.logins).toBe(1)
    }
    writeFileSync(knownHosts, keyLine('other-key'))
    await expect(run()).rejects.toThrow('Host key verification failed')
    if (active) {
      expect(active.destroyed).toBe(false)
      const closed = waitForChannelClose(active, 'hold-channel', 5000)
      let reply = ''
      active.on('data', (bytes: Buffer) => {
        reply += bytes.toString()
      })
      active.write('finished')
      await closed
      expect(reply).toBe('finished')
      execFileSync(
        realSsh!,
        ['-F', config, '-S', connection.sharedLoginSocketPath()!, '-O', 'check', 'pinned'],
        { stdio: 'ignore' }
      )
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

    it.each(['no', 'accept-new'] as const)(
      'reuses only the actual first-contact key saved by OpenSSH under %s',
      async (strict) => {
        expect(await connectPinnedTo(null, { updateTrust: 'master', strict })).toBe(
          'system ssh connected'
        )
      }
    )

    it('keeps a verified master for a bare match that required no first-contact write', async () => {
      expect(
        await connectPinnedTo(null, {
          updateTrust: 'master',
          strict: 'accept-new',
          known: 'server-key',
          bare: true
        })
      ).toBe('system ssh connected')
    })

    it('leaves an existing KnownHostsCommand in charge of revocations', async () => {
      expect(
        await connectPinnedTo(null, {
          updateTrust: 'master',
          strict: 'accept-new',
          revokedByCommand: true
        })
      ).toContain('Host key verification failed')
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

    it.each(['other-key', 'different-type'] as const)(
      'accepts an originally trusted key despite an unused selected-client entry of %s',
      async (known) => {
        expect(await connectPinnedTo(null, { initial: 'same-key', known })).toBe(
          'system ssh connected'
        )
      }
    )

    it('keeps a valid store pin when only the selected client lists a conflicting key', async () => {
      expect(
        await connectPinnedTo('server-key', { initial: 'empty-user', known: 'other-key' })
      ).toBe('system ssh connected')
      expect(
        await connectPinnedTo('other-key', { initial: 'empty-user', known: 'server-key' })
      ).toContain('Host key verification failed')
    })

    it('retains an original plain key also listed as a selected-only CA', async () => {
      expect(
        await connectPinnedTo(null, {
          initial: 'same-key',
          known: 'server-key',
          selectedAuthority: true
        })
      ).toBe('system ssh connected')
    })

    it('does not let a selected port entry shadow the original strict bare-host key', async () => {
      expect(
        await connectPinnedTo(null, { strict: 'yes', initial: 'bare-other', known: 'server-key' })
      ).toContain('Host key verification failed')
      expect(
        await connectPinnedTo(null, { strict: 'yes', initial: 'bare-server', known: 'other-key' })
      ).toBe('system ssh connected')
    })

    it('does not start an implicit LocalForward on a rerouted login', async () => {
      // The test server already owns the configured port. An implicit forward would fail.
      expect(await connectPinnedTo('server-key', { configuredForward: true })).toBe(
        'system ssh connected'
      )
    })

    it('does not replace an unknown selected-client policy with a first-contact grant', async () => {
      expect(
        await connectPinnedTo(null, {
          initial: 'ask-original',
          strict: 'yes',
          confirm: () => 'yes'
        })
      ).toContain('Host key verification failed')
    })

    it('refuses a conflicting selected key if its exclusion cannot be published', async () => {
      vi.spyOn(durable, 'writeFileDurable').mockRejectedValue(new Error('read only'))
      expect(await connectPinnedTo(null, { initial: 'conflict', known: 'server-key' })).toContain(
        'Host key verification failed'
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
