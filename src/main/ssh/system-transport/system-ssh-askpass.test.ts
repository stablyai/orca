import { execFile, execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import ssh2 from 'ssh2'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SshConnectionState, SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { SshConnection } from '../connection/ssh-connection'
import type { SshCredentialKind } from '../connection/ssh-connection-callbacks'
import {
  classifySystemSshAskpassPrompt,
  createSystemSshAskpassBridge,
  supportsSystemSshAskpass
} from './system-ssh-askpass'
import {
  findSystemSsh,
  findSystemSshForSecurityKey,
  hasUsableSecurityKeyProvider
} from './system-ssh-binary'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function runAskpass(
  wrapperPath: string,
  prompt: string,
  env: NodeJS.ProcessEnv
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      wrapperPath,
      [prompt],
      { env, encoding: 'utf8', timeout: 10_000 },
      (err, stdout, stderr) => {
        const code = err && 'code' in err && typeof err.code === 'number' ? err.code : err ? 1 : 0
        resolve({ code, stdout: stdout ?? '', stderr: stderr ?? '' })
      }
    )
  })
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('classifySystemSshAskpassPrompt', () => {
  it('refuses host-key confirmations by promptType or wording', () => {
    expect(
      classifySystemSshAskpassPrompt(
        'Are you sure you want to continue connecting (yes/no/[fingerprint])?',
        '',
        'example.com'
      )
    ).toEqual({ action: 'refuse' })

    expect(classifySystemSshAskpassPrompt('Confirm key use?', 'confirm', 'example.com')).toEqual({
      action: 'refuse'
    })
  })

  it('treats OpenSSH FIDO2 presence notices as non-input notifications', () => {
    expect(
      classifySystemSshAskpassPrompt(
        'Confirm user presence for key ED25519-SK SHA256:abc',
        'none',
        'example.com'
      )
    ).toEqual({ action: 'notify-presence' })

    expect(
      classifySystemSshAskpassPrompt(
        'Confirm user presence for key ED25519-SK SHA256:abc',
        '',
        'example.com'
      )
    ).toEqual({ action: 'notify-presence' })
  })

  it('routes FIDO2 PIN, key passphrase, and password prompts accurately', () => {
    expect(
      classifySystemSshAskpassPrompt(
        'Enter PIN for ED25519-SK key /Users/alice/.ssh/id_ed25519_sk:',
        '',
        'example.com'
      )
    ).toEqual({
      action: 'prompt',
      kind: 'keyboard-interactive',
      detail: 'Enter PIN for ED25519-SK key /Users/alice/.ssh/id_ed25519_sk:',
      echo: false
    })

    expect(
      classifySystemSshAskpassPrompt(
        "Enter passphrase for key '/Users/alice/.ssh/id_ed25519':",
        '',
        'example.com'
      )
    ).toEqual({
      action: 'prompt',
      kind: 'passphrase',
      detail: '/Users/alice/.ssh/id_ed25519',
      echo: false
    })

    expect(
      classifySystemSshAskpassPrompt("alice@example.com's password:", '', 'example.com')
    ).toEqual({
      action: 'prompt',
      kind: 'password',
      detail: 'alice@example.com',
      echo: false
    })
  })
})

describe('createSystemSshAskpassBridge', () => {
  it('refuses win32 so server-controlled prompts never pass through cmd.exe', async () => {
    expect(supportsSystemSshAskpass('win32')).toBe(false)
    const bridge = await createSystemSshAskpassBridge({
      fallbackHostDetail: 'win.example',
      platform: 'win32',
      requestCredential: async () => 'unused'
    })
    expect(bridge).toBeNull()
  })

  it.skipIf(process.platform === 'win32')(
    'enforces bearer auth, preserves shell metacharacters verbatim, stops prompting after cancel, and cleans up temp files',
    async () => {
      const prompts: { kind: SshCredentialKind; detail: string; echo: boolean | undefined }[] = []
      let interactionStarts = 0
      let interactionCompletes = 0
      let nextAnswer: string | null = '1234\r\n56'
      const bridge = await createSystemSshAskpassBridge({
        fallbackHostDetail: 'fido.example',
        onInteractionStart: () => {
          interactionStarts += 1
        },
        onInteractionComplete: () => {
          interactionCompletes += 1
        },
        requestCredential: async (kind, detail, echo) => {
          prompts.push({ kind, detail, echo })
          return nextAnswer
        }
      })
      expect(bridge).not.toBeNull()
      if (!bridge) {
        return
      }

      const wrapperPath = bridge.env.SSH_ASKPASS!
      const bridgeDir = dirname(wrapperPath)
      expect(existsSync(wrapperPath)).toBe(true)
      expect(bridge.env.DISPLAY).toBeUndefined()

      try {
        // Invalid token over loopback TCP must be rejected without invoking requestCredential.
        const port = Number(bridge.env.ORCA_SSH_ASKPASS_PORT)
        const invalidClosed = await new Promise<string>((resolve) => {
          const sock = createConnection({ host: '127.0.0.1', port })
          let data = ''
          sock.on('connect', () => {
            sock.write(
              `${JSON.stringify({ token: 'wrong', prompt: 'Enter PIN:', promptType: '' })}\n`
            )
          })
          sock.on('data', (chunk) => {
            data += chunk.toString('utf8')
          })
          sock.on('close', () => resolve(data))
        })
        expect(invalidClosed).toBe('')
        expect(prompts).toHaveLength(0)

        // Host key confirm must fail closed without prompting UI.
        const hostKeyConfirm = await runAskpass(
          wrapperPath,
          'Are you sure you want to continue connecting (yes/no/[fingerprint])?',
          { ...process.env, ...bridge.env, SSH_ASKPASS_PROMPT: 'confirm' }
        )
        expect(hostKeyConfirm.code).not.toBe(0)
        expect(hostKeyConfirm.stdout).toBe('')
        expect(prompts).toHaveLength(0)

        // Hardware presence notice extends timeout and exits 0 without prompting UI.
        const touchNotice = await runAskpass(
          wrapperPath,
          'Confirm user presence for key ED25519-SK SHA256:test',
          { ...process.env, ...bridge.env, SSH_ASKPASS_PROMPT: 'none' }
        )
        expect(touchNotice.code).toBe(0)
        expect(interactionStarts).toBe(1)
        expect(prompts).toHaveLength(0)

        // Hostile server prompt containing shell metacharacters arrives verbatim without expansion.
        const hostilePrompt = 'Verify "$(echo pwned)" `id` & | ; %PATH%:'
        const pinReply = await runAskpass(wrapperPath, hostilePrompt, {
          ...process.env,
          ...bridge.env
        })
        expect(pinReply.code).toBe(0)
        expect(pinReply.stdout).toBe('123456\n')
        expect(interactionStarts).toBe(2)
        expect(interactionCompletes).toBe(1)
        expect(prompts).toEqual([
          {
            kind: 'keyboard-interactive',
            detail: hostilePrompt,
            echo: false
          }
        ])

        // Cancelling a prompt latches probe cancellation and suppresses follow-up fallback prompts.
        nextAnswer = null
        const cancelledReply = await runAskpass(wrapperPath, 'Enter PIN:', {
          ...process.env,
          ...bridge.env
        })
        expect(cancelledReply.code).not.toBe(0)
        expect(bridge.wasCancelled()).toBe(true)
        expect(prompts).toHaveLength(2)

        const suppressedReply = await runAskpass(wrapperPath, "alice@fido.example's password:", {
          ...process.env,
          ...bridge.env
        })
        expect(suppressedReply.code).not.toBe(0)
        expect(prompts).toHaveLength(2)
      } finally {
        await bridge.dispose()
      }

      expect(existsSync(bridgeDir)).toBe(false)
    }
  )

  it.skipIf(process.platform === 'win32').each([
    { require: 'force', answeredBy: 'helper' },
    { require: 'Prefer', answeredBy: 'helper' },
    { require: '', answeredBy: 'orca' },
    { require: 'never', answeredBy: 'orca' }
  ])(
    'with SSH_ASKPASS_REQUIRE="$require" lets $answeredBy answer credentials but never host keys',
    async ({ require, answeredBy }) => {
      const dir = makeTempDir('orca user askpass-')
      const helperPath = join(dir, 'helper.sh')
      const helperLog = join(dir, 'prompts')
      writeFileSync(
        helperPath,
        `#!/bin/sh\nprintf '%s|%s\\n' "$SSH_ASKPASS" "$1" >> "${helperLog}"\necho helper\n`,
        { mode: 0o700 }
      )
      vi.stubEnv('SSH_ASKPASS', helperPath)
      vi.stubEnv('SSH_ASKPASS_REQUIRE', require)
      let interactionStarts = 0
      const bridge = await createSystemSshAskpassBridge({
        fallbackHostDetail: 'host.example',
        onInteractionStart: () => {
          interactionStarts += 1
        },
        requestCredential: async () => 'orca'
      })
      if (!bridge) {
        throw new Error('Expected an askpass bridge')
      }
      const wrapperPath = bridge.env.SSH_ASKPASS ?? ''
      const env = { ...process.env, ...bridge.env }

      try {
        const hostKey = await runAskpass(
          wrapperPath,
          'Are you sure you want to continue connecting (yes/no/[fingerprint])?',
          env
        )
        expect(hostKey).toMatchObject({ code: 1, stdout: '' })
        expect(existsSync(helperLog)).toBe(false)
        expect(interactionStarts).toBe(0)

        const prompt = 'Verify "$(echo pwned)" `id` password:'
        const reply = await runAskpass(wrapperPath, prompt, env)
        expect(reply).toMatchObject({ code: 0, stdout: `${answeredBy}\n` })
        expect(interactionStarts).toBe(1)
        expect(existsSync(helperLog) ? readFileSync(helperLog, 'utf8') : '').toBe(
          answeredBy === 'helper' ? `${helperPath}|${prompt}\n` : ''
        )
      } finally {
        await bridge.dispose()
      }
    }
  )
})

describe('findSystemSshForSecurityKey', () => {
  it('detects usable SecurityKeyProvider values from ssh -G output', async () => {
    expect(await hasUsableSecurityKeyProvider('securitykeyprovider internal\n', undefined)).toBe(
      true
    )
    expect(
      await hasUsableSecurityKeyProvider('securitykeyprovider $SSH_SK_PROVIDER\n', undefined)
    ).toBe(false)
    expect(
      await hasUsableSecurityKeyProvider(
        'securitykeyprovider $SSH_SK_PROVIDER\n',
        '/opt/lib/libsk-libfido2.dylib',
        (path) => path === '/opt/lib/libsk-libfido2.dylib'
      )
    ).toBe(true)
    expect(await hasUsableSecurityKeyProvider('securitykeyprovider none\n', undefined)).toBe(false)
    expect(
      await hasUsableSecurityKeyProvider(
        'securitykeyprovider /opt/lib/missing.dylib\n',
        undefined,
        () => false
      )
    ).toBe(false)
  })

  it('prefers the first candidate whose ssh -G reports a usable security key provider', async () => {
    const selected = await findSystemSshForSecurityKey({
      candidates: ['/usr/bin/ssh', '/opt/homebrew/bin/ssh', '/usr/local/bin/ssh'],
      probe: async (candidate) => candidate === '/opt/homebrew/bin/ssh'
    })
    expect(selected).toBe('/opt/homebrew/bin/ssh')
  })

  it('falls back to the first candidate when none reports a usable provider', async () => {
    const selected = await findSystemSshForSecurityKey({
      candidates: ['/usr/bin/ssh', '/usr/local/bin/ssh'],
      probe: async () => false
    })
    expect(selected).toBe('/usr/bin/ssh')
  })
})

describe('SshConnection system SSH askpass integration', () => {
  it.skipIf(process.platform === 'win32' || !findSystemSsh())(
    'authenticates real OpenSSH probe and follow-up exec without ControlMaster, and fails closed on cancel',
    async () => {
      const dir = makeTempDir('orca-askpass-real-ssh-')
      const hostKeyPath = join(dir, 'host_key')
      const clientKeyPath = join(dir, 'client_key')
      const secret = 'orca-pin-44129'
      execFileSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', hostKeyPath, '-q'])
      execFileSync('ssh-keygen', ['-t', 'ed25519', '-N', secret, '-f', clientKeyPath, '-q'])
      const clientPub = ssh2.utils.parseKey(readFileSync(`${clientKeyPath}.pub`))
      if (clientPub instanceof Error || Array.isArray(clientPub)) {
        throw new Error('Failed to parse generated test public key')
      }

      const server = new ssh2.Server({ hostKeys: [readFileSync(hostKeyPath)] }, (client) => {
        client.on('authentication', (ctx) => {
          if (
            ctx.method === 'publickey' &&
            ctx.key.algo === clientPub.type &&
            ctx.key.data.equals(clientPub.getPublicSSH())
          ) {
            if (ctx.signature && ctx.blob) {
              if (clientPub.verify(ctx.blob, ctx.signature, ctx.hashAlgo)) {
                ctx.accept()
              } else {
                ctx.reject()
              }
              return
            }
            ctx.accept()
            return
          }
          ctx.reject(['publickey'])
        })
        client.on('ready', () => {
          client.on('session', (accept) => {
            const session = accept()
            session.on('exec', (acceptExec, _reject, info) => {
              const stream = acceptExec()
              if (info.command.includes('FOLLOWUP-OK')) {
                stream.write('FOLLOWUP-OK\n')
              } else {
                stream.write('ORCA-SYSTEM-SSH-OK\n')
              }
              stream.exit(0)
              stream.end()
            })
          })
        })
      })

      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        throw new Error('Expected TCP address for mock SSH server')
      }

      vi.stubEnv('ORCA_SSH_FORCE_SYSTEM_TRANSPORT', '1')
      vi.stubEnv('SSH_AUTH_SOCK', '')

      const sshConfigPath = join(dir, 'ssh_config')
      writeFileSync(
        sshConfigPath,
        [
          'Host askpass-real-test',
          '  HostName 127.0.0.1',
          `  Port ${address.port}`,
          '  User alice',
          `  IdentityFile ${clientKeyPath}`,
          '  IdentitiesOnly yes',
          '  StrictHostKeyChecking no',
          '  UserKnownHostsFile /dev/null',
          ''
        ].join('\n')
      )

      const realSsh = findSystemSsh()!
      const sshWrapper = join(dir, 'ssh-wrapper.sh')
      writeFileSync(sshWrapper, `#!/bin/sh\nexec "${realSsh}" -F "${sshConfigPath}" "$@"\n`, {
        mode: 0o700
      })
      chmodSync(sshWrapper, 0o700)
      vi.stubEnv('ORCA_SYSTEM_SSH_PATH', sshWrapper)

      const configTarget: SshTarget = {
        id: 'askpass-real-test',
        label: 'askpass-real-test',
        host: '127.0.0.1',
        port: address.port,
        username: 'alice',
        identityFile: clientKeyPath,
        identitiesOnly: true,
        configHost: 'askpass-real-test',
        source: 'ssh-config',
        systemSshConnectionReuse: false
      }

      try {
        // 1. Supplying the passphrase succeeds on probe AND on a follow-up exec without ControlMaster.
        const states: SshConnectionState[] = []
        const seenPrompts: { kind: SshCredentialKind; detail: string }[] = []
        const conn = new SshConnection(configTarget, {
          onStateChange: (_id, state) => states.push(state),
          onCredentialRequest: async (_id, kind, detail) => {
            seenPrompts.push({ kind, detail })
            return secret
          }
        })
        await conn.connect()
        expect(conn.getState().status).toBe('connected')
        expect(seenPrompts).toEqual([{ kind: 'passphrase', detail: clientKeyPath }])

        const askpassDir = dirname(conn.getSystemSshBuildArgsOptions().env!.SSH_ASKPASS!)
        expect(existsSync(askpassDir)).toBe(true)

        const execChannel = await conn.exec('echo FOLLOWUP-OK', {
          wrapCommand: false,
          closeStdin: true
        })
        const execOut = await new Promise<string>((resolve, reject) => {
          let stdout = ''
          execChannel.on('data', (chunk: Buffer) => {
            stdout += chunk.toString('utf8')
          })
          execChannel.on('error', reject)
          execChannel.on('close', (code: number | null) => {
            if (code !== 0) {
              reject(new Error(`follow-up exec exited ${code}`))
              return
            }
            resolve(stdout.trim())
          })
        })
        expect(execOut).toBe('FOLLOWUP-OK')
        expect(seenPrompts).toHaveLength(2)

        conn.disconnect()
        await vi.waitFor(() => expect(existsSync(askpassDir)).toBe(false))

        // 2. Cancelling the prompt fails immediately with auth-failed (no retry loop).
        let cancelPromptCalls = 0
        const cancelConn = new SshConnection(configTarget, {
          onStateChange: () => {},
          onCredentialRequest: async () => {
            cancelPromptCalls += 1
            return null
          }
        })
        await expect(cancelConn.connect()).rejects.toThrow(/authentication cancelled/i)
        expect(cancelConn.getState().status).toBe('auth-failed')
        expect(cancelPromptCalls).toBe(1)
        cancelConn.disconnect()
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()))
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'answers OpenSSH FIDO2 verify-required PIN and handles presence notice during system SSH probe',
    async () => {
      const dir = makeTempDir('orca-askpass-fido2-stub-')
      const stubSsh = join(dir, 'fake-fido2-ssh.sh')
      writeFileSync(
        stubSsh,
        [
          '#!/bin/sh',
          'if [ "$1" = "-G" ]; then exit 1; fi',
          'if [ -z "$SSH_ASKPASS" ] || [ "$SSH_ASKPASS_REQUIRE" != "force" ]; then',
          '  echo "read_passphrase: cannot open /dev/tty" >&2',
          '  exit 255',
          'fi',
          'pin=$("$SSH_ASKPASS" "Enter PIN for ED25519-SK key /home/alice/.ssh/id_ed25519_sk:") || exit 255',
          'if [ "$pin" != "987654" ]; then',
          '  echo "Permission denied (publickey)." >&2',
          '  exit 255',
          'fi',
          'SSH_ASKPASS_PROMPT=none "$SSH_ASKPASS" "Confirm user presence for key ED25519-SK SHA256:abc" >/dev/null || exit 255',
          'echo "ORCA-SYSTEM-SSH-OK"',
          'exit 0',
          ''
        ].join('\n'),
        { mode: 0o700 }
      )
      chmodSync(stubSsh, 0o700)

      vi.stubEnv('ORCA_SSH_FORCE_SYSTEM_TRANSPORT', '1')
      vi.stubEnv('ORCA_SYSTEM_SSH_PATH', stubSsh)

      const prompts: { kind: SshCredentialKind; detail: string; echo: boolean | undefined }[] = []
      const target: SshTarget = {
        id: 'fido2-pin-host',
        label: 'fido2-pin-host',
        host: 'fido2.example',
        port: 22,
        username: 'alice',
        source: 'manual',
        systemSshConnectionReuse: false
      }
      const conn = new SshConnection(target, {
        onStateChange: () => {},
        onCredentialRequest: async (_id, kind, detail, echo) => {
          prompts.push({ kind, detail, echo })
          return '987654'
        }
      })

      try {
        await conn.connect()
        expect(conn.getState().status).toBe('connected')
        expect(prompts).toEqual([
          {
            kind: 'keyboard-interactive',
            detail: 'Enter PIN for ED25519-SK key /home/alice/.ssh/id_ed25519_sk:',
            echo: false
          }
        ])
      } finally {
        conn.disconnect()
      }
    }
  )
})
