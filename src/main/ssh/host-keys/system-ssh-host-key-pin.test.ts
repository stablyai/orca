import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as ssh2 from 'ssh2'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import * as durable from '../../filesystem/durable-file-write'
import * as pinFiles from './system-ssh-host-key-pin'
import { SshConnection } from '../connection/ssh-connection'
import { SystemSshSession } from '../connection/system-ssh-session'
import { SharedLoginPortForwardProvider } from '../port-forwarding/system-ssh-port-forward-provider'
import { findSystemSsh } from '../system-transport/system-ssh-binary'
import { startSystemSshDynamicForwardProcess } from '../system-transport/forwarding/system-ssh-dynamic-forward-process'
import { startSystemSshPortForwardProcess } from '../system-transport/forwarding/system-ssh-forward-process'
import { waitForChannelClose } from '../system-transport/system-ssh-operation-lifecycle'
import { initSshHostKeyStoreFile, loadTrustedHostKeys, trustHostKey } from './ssh-host-key-store'
import {
  startPinTestServer,
  startUserMaster,
  writePinTestClient,
  type PinTestOptions,
  type TestKey
} from './system-ssh-host-key-pin.test-fixture'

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
  options: PinTestOptions = {}
): Promise<string> {
  // A path can contain spaces and even "-G" without being a config query.
  const dir = mkdtempSync(join(tmpdir(), 'orca pin -G'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  vi.stubEnv('HOME', dir)
  vi.stubEnv('SSH_AUTH_SOCK', '')
  vi.stubEnv('ORCA_SSH_FORCE_SYSTEM_TRANSPORT', options.configuredSystem ? '1' : undefined)
  const server = await startPinTestServer(dir, options, cleanups)
  const { port, publicKey, postQuantumKey, observed, rotate } = server
  if (options.sessionWriteFailure) {
    vi.spyOn(pinFiles, 'createSessionHostKeyFile').mockResolvedValue({
      sessionKnownHostsFile: join(postQuantumKey, 'unwritable'),
      dispose: async () => {}
    })
  }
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
  // macOS temp paths can exceed the Unix socket limit.
  const runtime = mkdtempSync('/tmp/orca-pin-')
  cleanups.push(() => rmSync(runtime, { recursive: true, force: true }))
  vi.stubEnv('XDG_RUNTIME_DIR', runtime)
  const { host, keyLine, socket, agentSocket, config, knownHosts, wrapper } = writePinTestClient(
    dir,
    realSsh!,
    runtime,
    server,
    options
  )
  if (options.forwardAgent) {
    // Only the forwarding request matters. The fixture agent has no identities.
    const agent = createServer((socket) => socket.end())
    agent.listen(agentSocket)
    await once(agent, 'listening')
    cleanups.push(() => agent.close())
    vi.stubEnv('SSH_AUTH_SOCK', agentSocket)
  }
  vi.stubEnv('ORCA_SYSTEM_SSH_PATH', wrapper)
  if (options.userMaster) {
    startUserMaster(dir, config, realSsh!, keyLine('server-key'), cleanups)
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
    systemSshConnectionReuse: Boolean(
      options.userMaster || options.unsupportedCapture || options.updateTrust === 'master'
    )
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
  if (options.configuredSystem && result === 'system ssh connected') {
    const login = connection.getSystemSshBuildArgsOptions()
    expect(login.hostKeyPolicy).toBeUndefined()
    expect(login.resolvedConfig).toMatchObject({ hostname: '127.0.0.1', port })
  }
  if (
    result === 'system ssh connected' &&
    (options.updateTrust === 'master' || options.unsupportedCapture)
  ) {
    const master = connection.sharedLoginSocketPath()!
    cleanups.push(() => {
      if (existsSync(master)) {
        execFileSync(realSsh!, ['-F', config, '-S', master, '-O', 'exit', 'pinned'], {
          stdio: 'ignore'
        })
      }
    })
  }
  if (options.forwardAgent) {
    expect(observed.forwarded).toBe(options.forwardAgent === 'yes')
  }
  if (options.unsupportedCapture) {
    expect(existsSync(join(dir, 'unsupported'))).toBe(false)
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
    if (options.updateTrust === 'rotate') {
      await run()
      await rotate()
      await expect(run()).rejects.toThrow('Host key verification failed')
      expect(observed.logins).toBe(2)
      if (options.strict === 'accept-new') {
        await connection.disconnect()
        rmSync(join(dir, 'resolved'))
        const next = new SshConnection(target, { onStateChange: () => {} })
        cleanups.push(() => void next.disconnect())
        await expect(next.connect()).rejects.toThrow('Host key verification failed')
      } else {
        expect((await loadTrustedHostKeys()).records).toEqual([])
      }
      return result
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
      expect((await once(active, 'data'))[0].toString()).toBe('ready')
      expect(observed.logins).toBe(1)
    }
    writeFileSync(
      knownHosts,
      options.command === 'trusted' ? `@revoked ${keyLine('server-key')}` : keyLine('other-key')
    )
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
    const { sessionSignal, hostKeyPolicy } = connection.getSystemSshBuildArgsOptions()
    const file = hostKeyPolicy?.sessionFile
    expect(sessionSignal?.aborted).toBe(false)
    await connection.disconnect()
    expect(sessionSignal?.aborted).toBe(true)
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
    expect((await loadTrustedHostKeys()).records.map((record) => record.key)).toEqual(
      options.confirm ? [publicKey('server-key')] : []
    )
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

    it.each(['rotate', 'master'] as const)(
      'retains the first server and its verified socket after private enrollment (%s)',
      async (updateTrust) => {
        expect(
          await connectPinnedTo(null, { initial: 'bare-other', strict: 'no', updateTrust })
        ).toBe('system ssh connected')
      }
    )

    it('does not reopen private accept-new enrollment on the next connection', async () => {
      const confirm = vi.fn(() => 'yes')
      expect(
        await connectPinnedTo(null, {
          initial: 'bare-other',
          strict: 'accept-new',
          updateTrust: 'rotate',
          confirm
        })
      ).toBe('system ssh connected')
      expect(confirm).toHaveBeenCalledOnce()
    })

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
          command: 'revoked'
        })
      ).toContain('Host key verification failed')
    })

    it.each(['empty-user', 'conflict'] as const)(
      'refuses a selected-only KnownHostsCommand grant under original strict checking (%s)',
      async (initial) => {
        expect(
          await connectPinnedTo(null, {
            initial,
            selectedOnlyCommand: true,
            strict: 'yes',
            command: 'trusted'
          })
        ).toContain('Host key verification failed')
      }
    )

    it('retains an independent strict match and a KnownHostsCommand revocation', async () => {
      const trusted = { initial: 'same-key', selectedOnlyCommand: true, strict: 'yes' } as const
      expect(await connectPinnedTo(null, { ...trusted, command: 'trusted' })).toBe(
        'system ssh connected'
      )
      expect(await connectPinnedTo(null, { ...trusted, command: 'revoked' })).toContain(
        'Host key verification failed'
      )
    })

    it('fails the login when OpenSSH could not retain the session key under no', async () => {
      expect(
        await connectPinnedTo(null, {
          sessionWriteFailure: true,
          disabledUserFile: 'none',
          strict: 'no'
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

    it('does not reopen a supplemental trust file after checking its grants', async () => {
      expect(
        await connectPinnedTo(null, { initial: 'conflict', changeBeforeHandshake: true })
      ).toContain('Host key verification failed')
    })

    it('keeps first-contact approval available with a different bare key in the original file', async () => {
      const confirm = vi.fn(() => 'yes')
      expect(await connectPinnedTo(null, { initial: 'bare-other', confirm })).toBe(
        'system ssh connected'
      )
      expect(confirm).toHaveBeenCalledOnce()
    })

    it.each([{ unsupportedCapture: true }, { command: 'empty' }, { command: 'trusted' }] as const)(
      'reuses the verified master with no available KnownHostsCommand observer %o',
      async (options) => {
        expect(
          await connectPinnedTo(null, { ...options, strict: 'accept-new', updateTrust: 'master' })
        ).toBe('system ssh connected')
      }
    )

    it('rejects a replacement before the first command even without KnownHostsCommand', async () => {
      expect(
        await connectPinnedTo(null, {
          unsupportedCapture: true,
          strict: 'no',
          updateTrust: 'command'
        })
      ).toBe('system ssh connected')
    })

    it('keeps a refused KnownHostsCommand login diagnostic private', async () => {
      const error = await connectPinnedTo(null, {
        command: 'empty',
        rejectLogin: true,
        strict: 'accept-new',
        updateTrust: 'master'
      })
      expect(error).toContain('Permission denied')
      expect(error).not.toContain('debug1:')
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

    it.each([false, true])(
      'cannot satisfy original strict trust with a selected-only key (late %s)',
      async (late) => {
        expect(
          await connectPinnedTo(null, {
            initial: 'empty-user',
            strict: 'yes',
            known: late ? undefined : 'server-key',
            changeBeforeHandshake: late
          })
        ).toContain('Host key verification failed')
      }
    )

    it('keeps an original match without publishing an empty supplemental source', async () => {
      vi.spyOn(durable, 'writeFileDurable').mockRejectedValue(new Error('read only'))
      expect(await connectPinnedTo(null, { initial: 'same-key' })).toBe('system ssh connected')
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

    it('stops before login if the selected client cannot report its trust provider', async () => {
      // No SSH process should be handed an unverified configuration, even with a valid pin.
      vi.spyOn(SystemSshSession.prototype, 'connect').mockRejectedValue(
        new Error('Unexpected login with unresolved trust')
      )
      expect(
        await connectPinnedTo('server-key', { strict: 'yes', selectedProbe: 'unavailable' })
      ).toContain('Host key verification failed')
    })

    it('recovers the selected policy after a transient lookup failure for a pinned host', async () => {
      expect(
        await connectPinnedTo('server-key', { strict: 'yes', selectedProbe: 'transient' })
      ).toBe('system ssh connected')
      expect(
        await connectPinnedTo('server-key', {
          strict: 'yes',
          selectedProbe: 'transient',
          command: 'revoked'
        })
      ).toContain('Host key verification failed')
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

    it('keys configured-system logins by the selected executable’s endpoint', async () => {
      expect(
        await connectPinnedTo(null, {
          configuredSystem: true,
          initial: 'different-port',
          known: 'server-key',
          strict: 'yes'
        })
      ).toBe('system ssh connected')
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
