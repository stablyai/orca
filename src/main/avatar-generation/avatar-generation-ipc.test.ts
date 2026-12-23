import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as agyCredentials from '../antigravity/agy-credential-presence'
import type { IpcHandleListener } from '../ipc/lazy-ipc-handle-group'
import * as imageRun from './avatar-image-agent-run'
import { registerAvatarGenerationHandlers } from './avatar-generation-ipc'

let root: string
const TOKEN_FILE = '.gemini/antigravity-cli/antigravity-oauth-token'

vi.mock('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'orca-no-such-data') },
  ipcMain: {}
}))
vi.mock('../text-generation/execution/commit-message-agent-environment', () => ({
  // The file store keeps the real check away from this machine's own keychain.
  prepareLocalCommitMessageAgentEnv: async () => ({
    ok: true,
    env: {
      HOME: root,
      PATH: `${join(root, 'bin')}:/usr/bin:/bin`,
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1'
    }
  })
}))
vi.mock('./avatar-run-owner-lifetime', () => ({ abortWhenOwnerDocumentEnds: () => () => {} }))

async function write(path: string, contents: string): Promise<void> {
  await mkdir(join(root, path, '..'), { recursive: true })
  await writeFile(join(root, path), contents, { mode: 0o700 })
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-agy-picture-ipc-'))
  await write('bin/agy', '#!/bin/sh\n[ "$1" = --version ] && echo 1.5.31\n')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

function register() {
  const handlers = new Map<string, IpcHandleListener>()
  registerAvatarGenerationHandlers(() => undefined, {
    handle: (channel, listener) => handlers.set(channel, listener)
  })
  const call = (channel: string, args?: unknown): unknown =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the only reader of the event is mocked above.
    handlers.get(channel)?.({} as Parameters<IpcHandleListener>[0], args)
  return {
    call,
    generate: (requestId: string) =>
      call('avatarGeneration:generate', { requestId, description: 'a fox', agent: 'antigravity' })
  }
}

describe.skipIf(process.platform === 'win32')('Generate with Antigravity', () => {
  it('checks the sign-in afresh, whatever the picker was told', async () => {
    const check = vi.spyOn(agyCredentials, 'agyCredentialPresence')
    const run = vi.spyOn(imageRun, 'runAvatarImageAgent')
    const { call, generate } = register()
    await write(TOKEN_FILE, '{"token":"example"}')

    await call('avatarGeneration:capability')
    expect(check).not.toHaveBeenCalled()
    expect(await call('avatarGeneration:antigravitySignIn')).toBe('ready')

    await rm(join(root, TOKEN_FILE))
    expect(await generate('a')).toEqual({ ok: false, error: 'signed-out', agent: 'antigravity' })
    expect(run).not.toHaveBeenCalled()
  })

  it('starts no second run once the first ended signed out while the second was still checking', async () => {
    const check = vi.spyOn(agyCredentials, 'agyCredentialPresence').mockResolvedValueOnce('present')
    let endFirst: (outcome: { ok: false; error: 'signed-out' }) => void = () => {}
    const run = vi
      .spyOn(imageRun, 'runAvatarImageAgent')
      .mockReturnValue(new Promise((resolve) => (endFirst = resolve)))
    const { generate } = register()
    const first = generate('a')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1), { timeout: 10_000 })

    let answer: (presence: 'locked') => void = () => {}
    check.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    const second = generate('b')
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(2), { timeout: 10_000 })
    endFirst({ ok: false, error: 'signed-out' })
    await first
    answer('locked')

    expect(await second).toEqual({ ok: false, error: 'signed-out', agent: 'antigravity' })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('starts no run for an older request whose check times out after a newer one read signed out', async () => {
    let answer: (presence: 'locked') => void = () => {}
    const check = vi
      .spyOn(agyCredentials, 'agyCredentialPresence')
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockResolvedValueOnce('absent')
    const run = vi
      .spyOn(imageRun, 'runAvatarImageAgent')
      .mockResolvedValue({ ok: false, error: 'no-image' })
    const { generate } = register()
    const older = generate('a')
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(1), { timeout: 10_000 })
    expect(await generate('b')).toMatchObject({ error: 'signed-out' })
    answer('locked')

    expect(await older).toEqual({ ok: false, error: 'signed-out', agent: 'antigravity' })
    expect(run).not.toHaveBeenCalled()
  })
})
