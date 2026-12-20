import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { Store } from '../../persistence/loading-store/store'
import type { IpcHandleListener } from '../lazy-ipc-handle-group'
import { registerRepoCloneHandlers } from './repo-clone-lifecycle'

vi.mock('electron', () => ({ BrowserWindow: class {}, ipcMain: {} }))
vi.mock('./repo-added-telemetry', () => ({ emitRepoAdded: () => undefined }))
vi.mock('./repos-changed-notification', () => ({ notifyReposChanged: () => undefined }))
vi.mock('../../workspaces/creation/worktree-root-preparation', () => ({
  prepareLocalWorktreeRootForRepo: async () => undefined
}))

function cloneHandlers(
  store: Store
): (channel: string, sender: number, ...args: unknown[]) => Promise<unknown> {
  const handlers = new Map<string, IpcHandleListener>()
  registerRepoCloneHandlers(null, store, () => undefined, {
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    }
  })
  return (channel, sender, ...args) => {
    const handler = handlers.get(channel)
    if (!handler) {
      throw new Error(`Missing clone handler: ${channel}`)
    }
    const webContents: Pick<WebContents, 'id' | 'isDestroyed' | 'send'> = {
      id: sender,
      isDestroyed: () => false,
      send: () => undefined
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The handlers use only sender.id, isDestroyed and send.
    return Promise.resolve(handler({ sender: webContents } as IpcMainInvokeEvent, ...args))
  }
}

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' })
}

it('isolates desktop clone cancellation and releases a cleaned target for a real retry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-desktop-clone-'))
  const source = join(root, 'source')
  const started = Promise.withResolvers<void>()
  const disconnected = Promise.withResolvers<void>()
  const server = createServer((_request, response) => {
    response.once('close', () => disconnected.resolve())
    started.resolve()
  })
  try {
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'gitconfig'))
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    await mkdir(source)
    git(source, 'init', '-q')
    await writeFile(join(source, 'tracked.txt'), 'real checkout')
    git(source, 'add', 'tracked.txt')
    git(
      source,
      '-c',
      'user.name=Clone Test',
      '-c',
      'user.email=clone@example.invalid',
      'commit',
      '-qm',
      'initial'
    )
    const store = createSqliteTestStore(Store, { dataFile: join(root, 'profile', 'data.json') })
    const invoke = cloneHandlers(store)
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a TCP clone server')
    }
    const target = join(root, 'stalled')
    const clone = invoke('repos:clone', 1, {
      cloneId: 'clone-a',
      url: `http://127.0.0.1:${address.port}/stalled.git`,
      destination: root,
      folderName: 'stalled'
    })
    const outcome = clone.catch((error: unknown) => error)
    await Promise.race([
      started.promise,
      clone.then(() => {
        throw new Error('Stalled clone finished before cancellation')
      })
    ])

    await invoke('repos:cloneAbort', 2, 'clone-a')
    await invoke('repos:cloneAbort', 1, 'unrelated')
    await invoke('repos:clone', 1, {
      cloneId: 'clone-b',
      url: pathToFileURL(source).href,
      destination: root,
      folderName: 'concurrent'
    })
    await invoke('repos:cloneAbort', 1, 'clone-b')
    expect((await stat(target)).isDirectory()).toBe(true)

    await invoke('repos:cloneAbort', 1, 'clone-a')
    expect(await outcome).toMatchObject({ message: 'Clone aborted' })
    await disconnected.promise
    await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' })

    await invoke('repos:clone', 1, {
      cloneId: 'retry',
      url: pathToFileURL(source).href,
      destination: root,
      folderName: 'stalled'
    })
    await expect(readFile(join(target, 'tracked.txt'), 'utf8')).resolves.toBe('real checkout')
    expect(
      store
        .getRepos()
        .map((repo) => repo.displayName)
        .sort()
    ).toEqual(['concurrent', 'stalled'])
    await expect(readFile(join(root, 'concurrent', 'tracked.txt'), 'utf8')).resolves.toBe(
      'real checkout'
    )
  } finally {
    vi.unstubAllEnvs()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await closeTestStores()
    await rm(root, { recursive: true, force: true })
  }
})
