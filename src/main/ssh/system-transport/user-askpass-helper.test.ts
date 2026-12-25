import { execFile, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import {
  createReadStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestCredential } from '../../ipc/ssh/ssh-passphrase'
import {
  clearSshCredentialDeclined,
  isSshCredentialDeclined
} from '../authentication/ssh-credential-decline'
import { createSystemSshAskpassBridge, type SystemSshAskpassBridge } from './system-ssh-askpass'
import type { UserAskpassRequest } from './user-askpass-helper'

const TARGET = 'user-askpass-host'
const HOST_KEY_PROMPT = 'Are you sure you want to continue connecting (yes/no/[fingerprint])?'
let dir: string
let bridge: SystemSshAskpassBridge | null = null

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca user askpass-'))
})

afterEach(async () => {
  await bridge?.dispose()
  bridge = null
  vi.unstubAllEnvs()
  clearSshCredentialDeclined(TARGET)
  rmSync(dir, { recursive: true, force: true })
})

function writeHelper(body: string): string {
  const helperPath = join(dir, 'helper.sh')
  writeFileSync(helperPath, `#!/bin/sh\n${body}\n`, { mode: 0o700 })
  return helperPath
}

function writeLoggingHelper(ending: string): { helperPath: string; prompts: () => string } {
  const log = join(dir, 'prompts')
  return {
    helperPath: writeHelper(`printf '%s\\n' "$1" >> "${log}"\n${ending}`),
    prompts: () => (existsSync(log) ? readFileSync(log, 'utf8') : '')
  }
}

function askAsSsh(
  { env }: SystemSshAskpassBridge,
  prompt: string
): Promise<{ failed: boolean; stdout: string }> {
  return new Promise((resolve) => {
    execFile(
      env.SSH_ASKPASS ?? '',
      [prompt],
      { env: { ...process.env, ...env } },
      (error, stdout) => resolve({ failed: error !== null, stdout })
    )
  })
}

async function openBridge(
  answer: (userAskpass: UserAskpassRequest | undefined) => Promise<string | null | undefined>
): Promise<SystemSshAskpassBridge> {
  const opened = await createSystemSshAskpassBridge({
    fallbackHostDetail: 'host.example',
    requestCredential: (_kind, _detail, _echo, _abandoned, userAskpass) => answer(userAskpass)
  })
  if (!opened) {
    throw new Error('Expected an askpass bridge')
  }
  bridge = opened
  return opened
}

describe.skipIf(process.platform === 'win32')("the user's own SSH_ASKPASS helper", () => {
  it.each([
    { require: 'force', display: '', answeredBy: 'helper' },
    { require: 'Prefer', display: ':0', answeredBy: 'helper' },
    { require: 'prefer', display: '', answeredBy: 'orca' },
    { require: '', display: ':0', answeredBy: 'orca' },
    { require: 'never', display: ':0', answeredBy: 'orca' }
  ])(
    'with REQUIRE="$require" and DISPLAY="$display", $answeredBy answers credentials but never host keys',
    async ({ require, display, answeredBy }) => {
      const { helperPath, prompts } = writeLoggingHelper('printf "helper\\nsecond line\\n"')
      vi.stubEnv('SSH_ASKPASS', helperPath)
      vi.stubEnv('SSH_ASKPASS_REQUIRE', require)
      vi.stubEnv('DISPLAY', display)
      vi.stubEnv('WAYLAND_DISPLAY', '')
      const opened = await openBridge(async (userAskpass) =>
        userAskpass
          ? requestCredential(TARGET, 'password', 'host', false, undefined, undefined, userAskpass)
          : 'orca'
      )

      expect(await askAsSsh(opened, HOST_KEY_PROMPT)).toEqual({ failed: true, stdout: '' })
      expect(prompts()).toBe('')

      const prompt = 'Verify "$(echo pwned)" `id` password: '
      expect(await askAsSsh(opened, prompt)).toEqual({ failed: false, stdout: `${answeredBy}\n` })
      expect(prompts()).toBe(answeredBy === 'helper' ? `${prompt}\n` : '')
    }
  )

  it('runs a failing helper once per attempt and records the decline', async () => {
    const { helperPath, prompts } = writeLoggingHelper('exit 1')
    vi.stubEnv('SSH_ASKPASS', helperPath)
    vi.stubEnv('SSH_ASKPASS_REQUIRE', 'force')
    const opened = await openBridge((userAskpass) =>
      requestCredential(TARGET, 'password', 'host', false, undefined, undefined, userAskpass)
    )

    for (const user of ['first', 'second', 'third']) {
      expect((await askAsSsh(opened, `${user}@host's password:`)).failed).toBe(true)
    }
    expect(prompts()).toBe("first@host's password:\n")
    expect(opened.wasCancelled()).toBe(true)
    expect(isSshCredentialDeclined(TARGET)).toBe(true)
  })

  it('ends the helper and its dialog without a decline when its ssh has gone', async () => {
    const fifo = join(dir, 'alive')
    execFileSync('mkfifo', [fifo])
    // The child inherits fd 3, so the pipe ends only once the whole group is dead.
    const helperPath = writeHelper(`exec 3> "${fifo}"\necho open >&3\nsleep 600\necho late`)
    const alive = createReadStream(fifo)
    const command = new AbortController()
    const answer = requestCredential(TARGET, 'password', 'host', false, undefined, command.signal, {
      helperPath,
      prompt: 'password:'
    })
    await once(alive, 'data')
    command.abort()

    expect(await answer).toBeUndefined()
    await once(alive.resume(), 'end')
    expect(isSshCredentialDeclined(TARGET)).toBe(false)
  })
})
