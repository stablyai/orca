import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client, Server, utils, type ConnectConfig, type ParsedKey } from 'ssh2'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { parseSshGOutput } from '../config/ssh-g-config-resolution'
import { buildConnectConfig } from '../connection/ssh-connect-config'
import { SshConnectAttempts } from '../connection/ssh-connect-attempts'
import { SshSignIn } from './ssh-sign-in'
import {
  recoverFailedSsh2Attempt,
  type Ssh2CredentialFallbackHost
} from './ssh2-credential-fallback'
import { buildPasswordRetryConfig } from './ssh2-password-fallback'

const tempDir = mkdtempSync(join(tmpdir(), 'orca-ssh-r3-'))
const keyAPath = join(tempDir, 'key_a')
const keyBPath = join(tempDir, 'key_b')
const keyXPath = join(tempDir, 'key_x')
const encAPath = join(tempDir, 'enc_a')
const encBPath = join(tempDir, 'enc_b')
const encCPath = join(tempDir, 'enc_c')

const plainA = utils.generateKeyPairSync('ecdsa', { bits: 256 }).private
const plainB = utils.generateKeyPairSync('ecdsa', { bits: 256 }).private
const plainX = utils.generateKeyPairSync('ecdsa', { bits: 256 }).private
const encA = utils.generateKeyPairSync('ecdsa', {
  bits: 256,
  passphrase: 'pass-a',
  cipher: 'aes256-ctr',
  rounds: 1
}).private
const encB = utils.generateKeyPairSync('ecdsa', {
  bits: 256,
  passphrase: 'pass-b',
  cipher: 'aes256-ctr',
  rounds: 1
}).private

function parseUserKey(privateKey: string, passphrase?: string): ParsedKey {
  const parsed = utils.parseKey(privateKey, passphrase)
  if (parsed instanceof Error) {
    throw parsed
  }
  return Array.isArray(parsed) ? parsed[0] : parsed
}

function makeResolved(port: number, extraLines: string[] = []): ReturnType<typeof parseSshGOutput> {
  return parseSshGOutput(
    [
      'hostname 127.0.0.1',
      `port ${port}`,
      'identityagent none',
      'identitiesonly yes',
      ...extraLines
    ].join('\n')
  )
}

function connectClient(
  config: ConnectConfig,
  onKbi?: (
    name: string,
    instructions: string,
    prompts: { prompt: string; echo?: boolean }[]
  ) => Promise<string[] | null>
): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = new Client()
    client.once('ready', () => {
      client.end()
      resolve()
    })
    client.once('error', (err) => {
      client.end()
      reject(err)
    })
    if (onKbi) {
      client.on('keyboard-interactive', (name, instructions, _lang, prompts, finish) => {
        void onKbi(name, instructions, prompts).then((answers) => finish(answers ?? []))
      })
    }
    client.connect(config)
  })
}

let server: Server
let port: number
let serverMode: 'refuse-pw-then-kbi' | 'mfa-refuse-pw-then-kbi' | 'enc-b-only' | 'multi-pk-mfa' =
  'enc-b-only'
let kbiAnswersReceived: string[] = []
let publicKeySequence: Buffer[] = []

beforeAll(async () => {
  writeFileSync(keyAPath, plainA, { mode: 0o600 })
  writeFileSync(keyBPath, plainB, { mode: 0o600 })
  writeFileSync(keyXPath, plainX, { mode: 0o600 })
  writeFileSync(encAPath, encA, { mode: 0o600 })
  writeFileSync(encBPath, encB, { mode: 0o600 })
  writeFileSync(encCPath, encA, { mode: 0o600 })

  const pubA = parseUserKey(plainA).getPublicSSH()
  const pubB = parseUserKey(plainB).getPublicSSH()
  const pubEncB = parseUserKey(encB, 'pass-b').getPublicSSH()

  server = new Server(
    { hostKeys: [utils.generateKeyPairSync('ecdsa', { bits: 256 }).private] },
    (client) => {
      let stage = 0
      client.on('authentication', (ctx) => {
        if (ctx.method === 'publickey' && !ctx.signature) {
          publicKeySequence.push(ctx.key.data)
        }
        if (serverMode === 'refuse-pw-then-kbi' || serverMode === 'mfa-refuse-pw-then-kbi') {
          if (serverMode === 'mfa-refuse-pw-then-kbi' && stage === 0) {
            if (ctx.method === 'publickey' && ctx.key.data.equals(pubA)) {
              if (ctx.signature) {
                stage = 1
                ctx.reject(['password', 'keyboard-interactive'], true)
              } else {
                ctx.accept()
              }
              return
            }
            ctx.reject(['publickey'])
            return
          }
          if (ctx.method === 'none') {
            ctx.reject(['password', 'keyboard-interactive'])
            return
          }
          if (ctx.method === 'password') {
            ctx.reject(['password', 'keyboard-interactive'])
            return
          }
          if (ctx.method === 'keyboard-interactive') {
            ctx.prompt([{ prompt: 'Password: ', echo: false }], (answers) => {
              kbiAnswersReceived.push(...answers)
              if (answers[0] === 'fresh-pw') {
                ctx.accept()
              } else {
                ctx.reject(['keyboard-interactive'])
              }
            })
            return
          }
          ctx.reject(['password', 'keyboard-interactive'])
          return
        }
        if (serverMode === 'enc-b-only') {
          if (ctx.method === 'publickey' && ctx.key.data.equals(pubEncB)) {
            ctx.accept()
            return
          }
          ctx.reject(['publickey'])
          return
        }
        // multi-pk-mfa: publickey(A),publickey(B),password
        if (stage === 0) {
          if (ctx.method === 'publickey' && ctx.key.data.equals(pubA)) {
            if (ctx.signature) {
              stage = 1
              ctx.reject(['publickey'], true)
            } else {
              ctx.accept()
            }
            return
          }
          ctx.reject(['publickey'])
          return
        }
        if (stage === 1) {
          if (ctx.method === 'publickey' && ctx.key.data.equals(pubB)) {
            if (ctx.signature) {
              stage = 2
              ctx.reject(['password'], true)
            } else {
              ctx.accept()
            }
            return
          }
          ctx.reject(['publickey'])
          return
        }
        if (ctx.method === 'password' && ctx.password === 'mfa-pass') {
          ctx.accept()
          return
        }
        ctx.reject(['password'])
      })
    }
  )
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP address')
  }
  port = address.port
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  rmSync(tempDir, { recursive: true, force: true })
})

describe('ssh2 held-back keys and multi-factor credential fallback regressions', () => {
  it('marks cached password refused before keyboard-interactive on ordinary and rebuilt MFA configs', async () => {
    serverMode = 'refuse-pw-then-kbi'
    kbiAnswersReceived = []
    const target: SshTarget = {
      id: 'r3-target',
      label: 'r3-box',
      host: '127.0.0.1',
      port,
      username: 'alice',
      configHost: 'r3-box'
    }
    const attempts = new SshConnectAttempts()
    const generation = attempts.claim()
    const onCredentialRequest = vi.fn(async () => 'fresh-pw')
    const signIn = new SshSignIn(
      {
        target,
        attempts,
        callbacks: () => ({ onStateChange: () => {}, onCredentialRequest })
      },
      { password: 'stale-cached-password', passphrase: null }
    )
    const resolved = makeResolved(port)
    const config = buildConnectConfig(target, resolved, {
      onPasswordRefused: () => signIn.markCachedPasswordRefused()
    })
    config.password = signIn.cachedPassword!
    await connectClient(config, (name, instructions, prompts) =>
      signIn.answerKeyboardInteractive(
        target.label,
        name,
        instructions,
        prompts,
        generation,
        () => {}
      )
    )
    expect(onCredentialRequest).toHaveBeenCalledTimes(1)
    expect(kbiAnswersReceived).toEqual(['fresh-pw'])

    // Rebuilt MFA config also wires onPasswordRefused before keyboard-interactive.
    serverMode = 'mfa-refuse-pw-then-kbi'
    kbiAnswersReceived = []
    const mfaPrompts = vi.fn(async () => 'fresh-pw')
    const mfaSignIn = new SshSignIn(
      {
        target,
        attempts,
        callbacks: () => ({ onStateChange: () => {}, onCredentialRequest: mfaPrompts })
      },
      { password: 'stale-cached-password', passphrase: null }
    )
    const mfaResolved = makeResolved(port, [`identityfile ${keyAPath}`])
    const mfaInitial = buildConnectConfig(target, mfaResolved)
    mfaInitial.tryKeyboard = false
    await expect(connectClient(mfaInitial)).rejects.toThrow()
    const rebuilt = buildPasswordRetryConfig(
      () => buildConnectConfig(target, mfaResolved, { keyboardInteractiveOnly: true }),
      mfaInitial,
      mfaInitial,
      new Error('All configured authentication methods failed'),
      () => mfaSignIn.markCachedPasswordRefused()
    )
    rebuilt.password = mfaSignIn.cachedPassword!
    await connectClient(rebuilt, (name, instructions, prompts) =>
      mfaSignIn.answerKeyboardInteractive(
        target.label,
        name,
        instructions,
        prompts,
        generation,
        () => {}
      )
    )
    expect(mfaPrompts).toHaveBeenCalledTimes(1)
    expect(kbiAnswersReceived).toEqual(['fresh-pw'])
  })

  it('preserves a valid cached passphrase for key B when key A fails parsing, with or without prompter', async () => {
    serverMode = 'enc-b-only'
    const target: SshTarget = {
      id: 'r3-target',
      label: 'r3-box',
      host: '127.0.0.1',
      port,
      username: 'alice',
      configHost: 'r3-box'
    }
    const resolved = makeResolved(port, [`identityfile ${encAPath}`, `identityfile ${encBPath}`])
    for (const hasPrompter of [false, true]) {
      let cachedPassphrase: string | null = 'pass-b'
      const requestCredential = vi.fn(async () => 'should-not-prompt')
      const config = buildConnectConfig(target, resolved)
      config.passphrase = cachedPassphrase
      const host: Ssh2CredentialFallbackHost = {
        target,
        hasCredentialPrompter: () => hasPrompter,
        cachedPassphrase: () => cachedPassphrase,
        cachedPassword: () => null,
        setCachedPassphrase: (v) => {
          cachedPassphrase = v
        },
        setCachedPassword: () => {},
        markCachedPasswordRefused: () => {},
        isKeyboardInteractiveCancelled: () => false,
        isCurrentAttempt: () => true,
        connect: (cfg) => connectClient(cfg),
        respawnProxy: () => {},
        killProxyIfCurrent: () => {},
        probeSystemSsh: async () => {
          throw new Error('no system ssh')
        },
        isPinnedByOrcaHostKeyStore: () => false,
        resetSystemTransportIfCurrent: () => {},
        requestCredential
      }
      let firstError: unknown
      try {
        await connectClient(config)
      } catch (err) {
        firstError = err
      }
      await recoverFailedSsh2Attempt(
        firstError,
        { config, resolved, effectiveProxy: undefined },
        host
      )
      expect(cachedPassphrase).toBe('pass-b')
      expect(requestCredential).not.toHaveBeenCalled()
    }
  })

  it('keeps all accepted keys in stage order on publickey,publickey,password MFA retries without re-sending rejected or consumed keys', async () => {
    serverMode = 'multi-pk-mfa'
    publicKeySequence = []
    const target: SshTarget = {
      id: 'r3-target',
      label: 'r3-box',
      host: '127.0.0.1',
      port,
      username: 'alice',
      configHost: 'r3-box'
    }
    const resolved = makeResolved(port, [
      `identityfile ${keyXPath}`,
      `identityfile ${keyAPath}`,
      `identityfile ${keyBPath}`
    ])
    let cachedPassword: string | null = null
    const requestCredential = vi.fn(async () => 'mfa-pass')
    const config = buildConnectConfig(target, resolved)
    const host: Ssh2CredentialFallbackHost = {
      target,
      hasCredentialPrompter: () => true,
      cachedPassphrase: () => null,
      cachedPassword: () => cachedPassword,
      setCachedPassphrase: () => {},
      setCachedPassword: (v) => {
        cachedPassword = v
      },
      markCachedPasswordRefused: () => {},
      isKeyboardInteractiveCancelled: () => false,
      isCurrentAttempt: () => true,
      connect: (cfg) => connectClient(cfg),
      respawnProxy: () => {},
      killProxyIfCurrent: () => {},
      probeSystemSsh: async () => {
        throw new Error('no system ssh')
      },
      isPinnedByOrcaHostKeyStore: () => false,
      resetSystemTransportIfCurrent: () => {},
      requestCredential
    }
    let firstError: unknown
    try {
      await connectClient(config)
    } catch (err) {
      firstError = err
    }
    await recoverFailedSsh2Attempt(
      firstError,
      { config, resolved, effectiveProxy: undefined },
      host
    )
    expect(requestCredential).toHaveBeenCalledTimes(1)
    const pubX = parseUserKey(plainX).getPublicSSH()
    const pubA = parseUserKey(plainA).getPublicSSH()
    const pubB = parseUserKey(plainB).getPublicSSH()
    // First socket: stage 0 tries X then A (accepted); stage 1 skips consumed A, tries X then B.
    // Retry socket: replays only accepted keys A then B in stage order (never X).
    expect(publicKeySequence).toEqual([pubX, pubA, pubX, pubB, pubA, pubB])

    // Locally skipped encrypted keys after partial success must not consume MFA stages
    // or be recorded as accepted first factors.
    publicKeySequence = []
    cachedPassword = null
    const mfaWithLockedResolved = makeResolved(port, [
      `identityfile ${keyAPath}`,
      `identityfile ${encAPath}`,
      `identityfile ${encBPath}`,
      `identityfile ${encCPath}`,
      `identityfile ${keyBPath}`
    ])
    const mfaLockedPrompt = vi.fn(async () => 'mfa-pass')
    const mfaLockedConfig = buildConnectConfig(target, mfaWithLockedResolved)
    let lockedFirstErr: unknown
    try {
      await connectClient(mfaLockedConfig)
    } catch (err) {
      lockedFirstErr = err
    }
    await recoverFailedSsh2Attempt(
      lockedFirstErr,
      { config: mfaLockedConfig, resolved: mfaWithLockedResolved, effectiveProxy: undefined },
      { ...host, requestCredential: mfaLockedPrompt }
    )
    expect(mfaLockedPrompt).toHaveBeenCalledTimes(1)
    expect(publicKeySequence).toEqual([pubA, pubB, pubA, pubB])
  })
})
