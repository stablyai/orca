import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runAvatarImageAgent } from './avatar-image-agent-run'

vi.mock('electron', () => ({ app: { getPath: () => join(tmpdir(), 'orca-no-such-data') } }))

let root: string
let env: NodeJS.ProcessEnv

async function write(path: string, contents: string): Promise<void> {
  const file = join(root, path)
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, contents, { mode: 0o600 })
}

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

describe.skipIf(process.platform === 'win32')('a failed Antigravity picture run', () => {
  const run = async (stderr: string, stdout = '', code = 3) => {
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

  it('logs none of an error without a known status', async () => {
    const { logged } = await run(
      agyError(
        'blocked "a RED_DRAGON fox" RED_DRAGON (code 403) INTERNAL AIzaShortKey123 jane@corp accounts.google.com/o/oauth2/auth?state=xyz'
      )
    )
    expect(logged).toBe('[avatar-generation] Antigravity made no image (exit 3): no known status')
  })
})
