import type * as FsPromises from 'node:fs/promises'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type { Store } from '../../persistence/loading-store/store'
import { abortActiveDesktopClones } from './repo-clone-abort-state'
import { registerRepoCloneHandlers } from './repo-clone-lifecycle'

// Stands for Windows reporting an existing WSL folder missing: it looks absent and mkdir "makes" it.
const missed = vi.hoisted(() => ({ path: '' }))
// Stands for \\wsl.localhost, where a folder's creation time changes once Git writes into it.
const share = vi.hoisted(() => ({ on: false, birthtimeMs: 0 }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    lstat: (path: string) =>
      path === missed.path
        ? Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }))
        : actual
            .lstat(path)
            .then((stats) =>
              share.on ? Object.assign(stats, { birthtimeMs: ++share.birthtimeMs }) : stats
            ),
    mkdir: (path: string, options?: Parameters<typeof actual.mkdir>[1]) => {
      if (path !== missed.path) {
        return actual.mkdir(path, options)
      }
      missed.path = ''
      return Promise.resolve(undefined)
    }
  }
})

let parent: string

beforeEach(async () => {
  parent = await realpath(await mkdtemp(join(tmpdir(), 'orca-desktop-clone-')))
})

afterEach(async () => {
  missed.path = ''
  share.on = false
  await rm(parent, { recursive: true, force: true })
})

type Handler = Parameters<Parameters<typeof registerRepoCloneHandlers>[3]['handle']>[1]

function clone(url: string): Promise<unknown> {
  const handlers = new Map<string, Handler>()
  const stub: Pick<Store, 'getRepos'> = { getRepos: () => [] }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused clone only reads the saved projects.
  registerRepoCloneHandlers(null, stub as Store, () => {}, {
    handle: (channel, handler) => {
      handlers.set(channel, handler)
    }
  })
  const event = { sender: { send: () => {}, isDestroyed: () => false } }
  return Promise.resolve(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only sends progress to the sender.
    handlers.get('repos:clone')!(event as never, { url, destination: parent, folderName: 'target' })
  )
}

it.each(['a clone that works', 'a clone that fails'])(
  'keeps a folder that was reported missing after %s',
  async (kind) => {
    const source = join(parent, 'source')
    await mkdir(source)
    await gitExecFileAsync(['init'], { cwd: source, hostGit: true })
    const target = join(parent, 'target')
    await mkdir(target)
    await writeFile(join(target, 'work.txt'), 'unsaved work')
    missed.path = target

    await expect(
      clone(kind === 'a clone that works' ? source : join(parent, 'nowhere'))
    ).rejects.toThrow('Clone failed')

    expect(await readFile(join(target, 'work.txt'), 'utf8')).toBe('unsaved work')
    expect((await readdir(parent)).toSorted()).toEqual(['source', 'target'])
  }
)

it('leaves no folder behind when a clone fails on a share that changes creation times', async () => {
  share.on = true

  await expect(clone(join(parent, 'nowhere'))).rejects.toThrow('Clone failed')

  expect(await readdir(parent)).toEqual([])
})

it('ends a cancelled clone whose server never answers, so the same folder can be used again', async () => {
  const asked = Promise.withResolvers<void>()
  const server = createServer(() => asked.resolve())
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const cancelled = clone(`http://127.0.0.1:${port}/silent.git`)
    await Promise.race([asked.promise, cancelled])
    abortActiveDesktopClones()

    await expect(cancelled).rejects.toThrow('Clone aborted')
    expect(await readdir(parent)).toEqual([])
    await expect(clone(join(parent, 'nowhere'))).rejects.toThrow('Clone failed')
  } finally {
    server.closeAllConnections()
    server.close()
  }
})
