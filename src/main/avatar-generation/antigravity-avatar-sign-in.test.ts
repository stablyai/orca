import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fileCredentials from '../antigravity/native-file-credentials'
import * as linuxCredentials from '../antigravity/native-linux-credentials'
import * as macCredentials from '../antigravity/native-macos-credentials'
import { runAvatarImageAgent } from './avatar-image-agent-run'
import { probeAvatarGenerationCapability } from './avatar-generation-capability'

vi.mock('electron', () => ({ app: { getPath: () => join(tmpdir(), 'orca-no-such-data') } }))

const DESCRIPTION = 'a friendly fox'
let root: string
let env: NodeJS.ProcessEnv

async function write(path: string, contents: string): Promise<void> {
  const file = join(root, path)
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, contents, { mode: 0o600 })
}

const settings = (value: unknown) =>
  write('.gemini/antigravity-cli/settings.json', JSON.stringify(value))
const TOKEN_FILE = '.gemini/antigravity-cli/antigravity-oauth-token'

/** A fake `agy`: answers `--version`, and fails any other run the way `failure` says. */
async function fakeAgy(failure = { code: 3, stdout: '', stderr: '' }): Promise<void> {
  const agy = join(root, 'bin', 'agy')
  await write('stdout.txt', failure.stdout)
  await write('stderr.txt', failure.stderr)
  await write(
    'bin/agy',
    `#!/bin/sh\n[ "$1" = --version ] && echo 1.5.31 && exit 0\ncat '${root}/stdout.txt'\ncat '${root}/stderr.txt' >&2\nexit ${failure.code}\n`
  )
  await chmod(agy, 0o755)
}

const status = async (overrides: NodeJS.ProcessEnv = {}) =>
  (
    await probeAvatarGenerationCapability(async (agent) =>
      agent === 'antigravity' ? { ...env, ...overrides } : null
    )
  ).agents[0]?.status

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-agy-picture-'))
  // The file store keeps the real check away from this machine's own keychain.
  env = {
    HOME: root,
    PATH: `${join(root, 'bin')}:/usr/bin:/bin`,
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1'
  }
  await fakeAgy()
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('Antigravity sign-in before a picture', () => {
  it('is signed out with nothing to sign in with, and ready again once a login lands', async () => {
    expect(await status()).toBe('signed-out')
    await write(TOKEN_FILE, '{"token":"example"}')
    expect(await status()).toBe('ready')
  })

  it('stays signed out for a bare GEMINI_API_KEY, which agy ignores', async () => {
    expect(await status({ GEMINI_API_KEY: 'example' })).toBe('signed-out')
  })

  it('is ready for a unified login that a selected account writes', async () => {
    await write('.gemini/antigravity-cli/antigravity-oauth-token-unified-session', '')
    await write('.gemini/antigravity-cli/antigravity-oauth-token-unified', '{"token":"example"}')
    expect(await status()).toBe('ready')
  })

  it('is ready for an API key, gcloud or gateway setup without a Google login', async () => {
    expect(await status({ AGY_LLM_GATEWAY_URL: 'https://gateway.example.com' })).toBe('ready')
    expect(await status({ AGY_ADC_AUTH: '1' })).toBe('ready')
    await settings({ auth: { type: 'gemini-api-key' } })
    expect(await status({ GEMINI_API_KEY: 'example' })).toBe('ready')
    await settings({})
    expect(await status()).toBe('signed-out')
    await write('.gemini/config/config.json', '{"gateway":{"url":"https://gateway.example.com"}}')
    expect(await status()).toBe('ready')
  })

  it('is ready when a settings file cannot be understood', async () => {
    await write('.gemini/antigravity-cli/settings.json', '{broken')
    expect(await status()).toBe('ready')
    await settings({})
    await write('.gemini/config/config.json', '{broken')
    expect(await status()).toBe('ready')
  })

  it('follows the OS keychain, and is ready when it is locked or slow', async () => {
    // Pretends to be `os` only from the login check on, so the fake agy still starts normally.
    let os: NodeJS.Platform = 'darwin'
    const real = process.platform
    const platform = vi.spyOn(process, 'platform', 'get')
    vi.spyOn(fileCredentials, 'antigravityUsesFileStoreAsync').mockImplementation(async () => {
      platform.mockReturnValue(os)
      return false
    })
    const keyringStatus = async () => {
      platform.mockReturnValue(real)
      return status({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: undefined })
    }
    const mac = vi.spyOn(macCredentials, 'readAntigravityMacOSCredentialPresence')
    for (const [found, expected] of [
      ['present', 'ready'],
      ['locked', 'ready'],
      ['timeout', 'ready'],
      ['absent', 'signed-out']
    ] as const) {
      mac.mockResolvedValue(found)
      expect(await keyringStatus()).toBe(expected)
    }
    os = 'linux'
    const linux = vi.spyOn(linuxCredentials, 'readAntigravityLinuxCredential')
    linux.mockRejectedValue(new Error('locked'))
    expect(await keyringStatus()).toBe('ready')
    linux.mockResolvedValue(null)
    expect(await keyringStatus()).toBe('signed-out')
  })
})

describe.skipIf(process.platform === 'win32')('a failed Antigravity picture run', () => {
  const run = async (stderr: string, stdout = '', code = 3) => {
    await fakeAgy({ code, stdout, stderr })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const outcome = await runAvatarImageAgent({
      agent: 'antigravity',
      prompt: `Subject: ${DESCRIPTION}`,
      description: DESCRIPTION,
      env,
      signal: new AbortController().signal
    })
    return { outcome, logged: log.mock.calls.flat().join('\n') }
  }
  const agyError = (words: string) =>
    `error: failed\nAGY_ERROR: ${JSON.stringify({ short_error: words, retryable: false })}\n`

  it.each([
    ['INVALID_ARGUMENT (code 400): API key not valid. Please pass a valid API key.', 'signed-out'],
    ['UNAUTHENTICATED: Request had invalid authentication credentials.', 'signed-out'],
    ['PERMISSION_DENIED (code 403): Not available in your region', 'failed'],
    ['RESOURCE_EXHAUSTED (code 429): Too many requests', 'usage-limit'],
    ['UNAVAILABLE (code 503): dial tcp: connection refused', 'failed']
  ])('reads %s as %s and logs it', async (words, error) => {
    const { outcome, logged } = await run(agyError(words))
    expect(outcome).toEqual({ ok: false, error })
    expect(logged).toContain(words)
    expect(logged).toContain('exit 3')
  })

  it('logs no key, token, email, sign-in link, reply or description', async () => {
    const key = `AIza${'Example0'.repeat(5)}`
    const { logged } = await run(
      agyError(
        `denied for jane@example.com key ${key} Bearer abc.def at https://accounts.google.com/o/oauth2/auth?client_id=1`
      )
    )
    expect(logged).toContain('denied for')
    expect(logged).not.toMatch(/jane|AIza|abc\.def|google\.com|client_id/)

    const reply = JSON.stringify({
      event: 'result',
      result: { status: 'ERROR', response: 'I drew nothing', error: 'model overloaded' }
    })
    const fromResult = await run('', reply)
    expect(fromResult.logged).toContain('model overloaded')
    expect(fromResult.logged).not.toContain('I drew nothing')

    const echoed = await run(agyError('blocked prompt: "Subject: a friendly f..."'))
    expect(echoed.logged).toContain('withheld')
    expect(echoed.logged).not.toMatch(/friendly/)
  })
})
