import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
  await write('bin/codex', '#!/bin/sh\necho "image_generation  stable  true"\n')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

it.skipIf(process.platform === 'win32')(
  'starts Antigravity only on a sign-in answer, never on a version-only one',
  async () => {
    const check = vi.spyOn(agyCredentials, 'agyCredentialPresence')
    const run = vi
      .spyOn(imageRun, 'runAvatarImageAgent')
      .mockResolvedValue({ ok: false, error: 'no-image' })
    const handlers = new Map<string, IpcHandleListener>()
    registerAvatarGenerationHandlers(() => undefined, {
      handle: (channel, listener) => handlers.set(channel, listener)
    })
    const call = (channel: string, args?: unknown): unknown =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the only reader of the event is mocked above.
      handlers.get(channel)?.({} as Parameters<IpcHandleListener>[0], args)
    const generate = (agent: string) =>
      call('avatarGeneration:generate', { requestId: 'r', description: 'a fox', agent })

    expect(await call('avatarGeneration:capability')).toEqual({
      agents: [
        { agent: 'codex', status: 'ready' },
        { agent: 'antigravity', status: 'checking' }
      ]
    })
    await generate('codex')
    expect(run).toHaveBeenCalledTimes(1)
    expect(check).not.toHaveBeenCalled()

    // The version-only answer is still cached here.
    expect(await generate('antigravity')).toMatchObject({ ok: false, error: 'signed-out' })
    expect(check).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledTimes(1)

    await write(TOKEN_FILE, '{"token":"example"}')
    await generate('antigravity')
    expect(run).toHaveBeenCalledTimes(2)
  }
)
