import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as agyGate from '../../shared/shell/launch/agents/agy-shell-function'
import * as agyCredentials from '../antigravity/agy-credential-presence'
import * as fileCredentials from '../antigravity/native-file-credentials'
import * as linuxCredentials from '../antigravity/native-linux-credentials'
import * as macCredentials from '../antigravity/native-macos-credentials'
import { antigravityAvatarSignIn } from './antigravity-avatar-sign-in'
import { avatarRunFailure } from './avatar-image-agent-output'
import { runAvatarImageAgent } from './avatar-image-agent-run'

vi.mock('electron', () => ({ app: { getPath: () => join(tmpdir(), 'orca-no-such-data') } }))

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

const status = (overrides: NodeJS.ProcessEnv = {}) =>
  antigravityAvatarSignIn({ ...env, ...overrides })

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
  vi.useRealTimers()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('Antigravity sign-in before a picture', () => {
  it('is signed out with nothing to sign in with, and ready again once a login lands', async () => {
    expect(await status()).toBe('signed-out')
    await write(TOKEN_FILE, '{"token":"example"}')
    expect(await status()).toBe('ready')
  })

  it.each([
    'GEMINI_API_KEY',
    'ANTIGRAVITY_GEMINI_DIR',
    'ANTIGRAVITY_APP_DATA_DIR',
    'ANTIGRAVITY_CONFIG_REL_DIR',
    'JETSKI_APP_DATA_DIR',
    'JETSKI_OAUTH_TOKEN'
  ])('is ready when %s may sign agy in some other way', async (name) => {
    expect(await status({ [name]: 'example' })).toBe('ready')
    expect(await status({ [name]: '' })).toBe('signed-out')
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
    expect(await status()).toBe('ready')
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

  it('is ready when the check never finishes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const check = vi
      .spyOn(agyCredentials, 'agyCredentialPresence')
      .mockReturnValue(new Promise(() => {}))
    const answer = status()
    await vi.waitFor(() => expect(check).toHaveBeenCalled())
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await answer).toBe('ready')
    expect(vi.getTimerCount()).toBe(0)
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
    vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(false)
    await fakeAgy({ code, stdout, stderr })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const outcome = await runAvatarImageAgent({
      agent: 'antigravity',
      prompt: 'Subject: a friendly fox',
      env,
      signal: new AbortController().signal
    })
    return { outcome, logged: log.mock.calls.flat().join('\n') }
  }
  const agyError = (words: string) =>
    `error: failed\nAGY_ERROR: ${JSON.stringify({ short_error: words, retryable: false })}\n`

  it.each([
    [
      'INVALID_ARGUMENT (code 400)',
      'API key not valid. Please pass a valid API key.',
      'signed-out'
    ],
    ['UNAUTHENTICATED (code 16)', 'Request had invalid credentials.', 'signed-out'],
    ['PERMISSION_DENIED (code 403)', 'Not available in your region', 'failed'],
    ['RESOURCE_EXHAUSTED (code 429)', 'Too many requests', 'usage-limit'],
    ['UNAVAILABLE (code 503)', 'dial tcp: connection refused', 'failed']
  ])('logs only %s for "%s" and reads it as %s', async (known, words, error) => {
    const { outcome, logged } = await run(agyError(`${known}: ${words}`))
    expect(outcome).toEqual({ ok: false, error })
    expect(logged).toBe(`[avatar-generation] Antigravity made no image (exit 3): ${known}`)
  })

  it('logs none of an error without a known status', async () => {
    const { logged } = await run(
      agyError(
        'blocked "a RED_DRAGON fox" RED_DRAGON (code 403) INTERNAL AIzaShortKey123 jane@corp accounts.google.com/o/oauth2/auth?state=xyz'
      )
    )
    expect(logged).toBe('[avatar-generation] Antigravity made no image (exit 3): no known status')
  })
})

describe('a failed Codex or Grok picture run', () => {
  it.each([
    [
      'codex',
      'WARN mcp server "docs" failed to start: rpc error: code = Unauthenticated desc = token missing'
    ],
    ['codex', 'ERROR MCP client for search failed: API key expired.'],
    ['grok', 'proxy error: upstream returned UNAUTHENTICATED']
  ] as const)('does not ask %s to sign in for "%s"', (agent, stderr) => {
    expect(avatarRunFailure(agent, { code: 1, stdout: '', stderr })).toBe('failed')
  })
})
