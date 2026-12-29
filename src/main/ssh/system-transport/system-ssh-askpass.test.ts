import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as ProcessHost from '@orca/process-host'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SshCredentialKind } from '../connection/ssh-connection-callbacks'
import {
  classifySystemSshAskpassPrompt,
  createSystemSshAskpassBridge,
  supportsSystemSshAskpass
} from './system-ssh-askpass'
import { findSystemSshForKeyType, findSystemSshForSecurityKey } from './system-ssh-binary'
import { writeSshTestClient } from './testing/ssh-client.test-fixture'

vi.mock('@orca/process-host', async (importOriginal) => {
  const actual = await importOriginal<typeof ProcessHost>()
  return { ...actual, runProcess: vi.fn(actual.runProcess) }
})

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
})

describe('createSystemSshAskpassBridge', () => {
  it.skipIf(process.platform === 'win32')(
    'only accounts for the channel that requested a prompt',
    async () => {
      const requested = Promise.withResolvers<void>()
      const response = Promise.withResolvers<string>()
      const bridge = await createSystemSshAskpassBridge({
        fallbackHostDetail: 'test.invalid',
        requestCredential: async () => {
          requested.resolve()
          return response.promise
        }
      })
      if (!bridge) {
        throw new Error('Expected the local test bridge')
      }
      bridge.markConnected()
      const waiting = bridge.createCredentialWait()
      const stalled = bridge.createCredentialWait()
      vi.useFakeTimers({ toFake: ['performance'] })
      try {
        const done = runAskpass(waiting.env.SSH_ASKPASS!, 'Fixture question', waiting.env)
        const earlyExit = await Promise.race([requested.promise, done])
        if (earlyExit) {
          throw new Error(
            `askpass exited with code ${earlyExit.code} before requesting a credential`
          )
        }
        vi.advanceTimersByTime(11_000)
        expect(stalled.elapsedMs()).toBe(0)
        expect(waiting.elapsedMs()).toBe(11_000)
        response.resolve('fixture')
        expect((await done).code).toBe(0)
        vi.advanceTimersByTime(10_000)
        expect(waiting.elapsedMs()).toBe(11_000)
        expect(stalled.elapsedMs()).toBe(0)
      } finally {
        response.resolve('fixture')
        vi.useRealTimers()
        waiting.dispose()
        stalled.dispose()
        await bridge.dispose()
      }
    }
  )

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
})

describe('findSystemSshForKeyType', () => {
  it.skipIf(process.platform === 'win32')(
    'isolates a cancelled security-key fallback from another login',
    async () => {
      const dir = makeTempDir('orca-ssh-provider-')
      const started = join(dir, 'started')
      const candidates = [join(dir, 'preferred'), join(dir, 'fallback')]
      writeSshTestClient(
        candidates[0]!,
        `if [ ! -f "${started}" ]; then
  : > "${started}"
  exec /bin/sleep 30
fi
echo securitykeyprovider internal
`
      )
      writeSshTestClient(candidates[1]!, 'echo securitykeyprovider internal\n')
      const controller = new AbortController()
      const first = findSystemSshForSecurityKey({ candidates, signal: controller.signal })
      const cancelled = expect(first).rejects.toThrow('SSH connection attempt was cancelled')
      try {
        await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 10_000 })
        controller.abort()
        expect(await findSystemSshForSecurityKey({ candidates })).toBe(candidates[0])
      } finally {
        controller.abort()
        await cancelled
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'skips an earlier ssh that cannot load the key type',
    async () => {
      const [older, newer] = ['ssh-ed25519', 'ssh-ed25519\\nssh-orca-test-key'].map((keyTypes) => {
        const dir = makeTempDir('orca-ssh-key-type-')
        writeSshTestClient(join(dir, 'ssh'), `printf '${keyTypes}\\n'\n`)
        return dir
      })
      vi.stubEnv('ORCA_SYSTEM_SSH_PATH', undefined)
      vi.stubEnv('PATH', `${older}:${newer}`)

      expect(await findSystemSshForKeyType('ssh-orca-test-key')).toBe(join(newer!, 'ssh'))
    }
  )

  it.skipIf(process.platform === 'win32')(
    'stops probing once the attempt is cancelled',
    async () => {
      const [hanging, next] = [makeTempDir('orca-ssh-hang-'), makeTempDir('orca-ssh-next-')]
      for (const dir of [hanging, next]) {
        writeSshTestClient(join(dir, 'ssh'), 'exit 1\n')
      }
      vi.stubEnv('ORCA_SYSTEM_SSH_PATH', undefined)
      vi.stubEnv('PATH', `${hanging}:${next}`)
      const controller = new AbortController()

      // Installation paths precede PATH. Cancel the first probe deterministically,
      // regardless of which clients are installed or how slowly a process starts.
      const started = Promise.withResolvers<AbortSignal | undefined>()
      const finish = Promise.withResolvers<void>()
      const probes: string[] = []
      vi.mocked(ProcessHost.runProcess).mockImplementation(async ({ program, signal }) => {
        probes.push(program)
        started.resolve(signal)
        await finish.promise
        return { code: 1, signal: null, stdout: '', stderr: '', timedOut: false }
      })
      try {
        const scan = findSystemSshForKeyType('ssh-orca-test-key', controller.signal)
        const running = await started.promise
        controller.abort()
        finish.resolve()
        await expect(scan).rejects.toThrow('SSH connection attempt was cancelled')
        expect(running?.aborted).toBe(true)
        expect(probes).toHaveLength(1)
      } finally {
        controller.abort()
        finish.resolve()
        vi.mocked(ProcessHost.runProcess).mockReset()
      }
    }
  )
})
