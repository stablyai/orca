import type { Dirent } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const STALLED_LINK = '/Users/ada/.claude/projects/-Volumes-offline-share-project'
const releaseStalled = vi.hoisted(() => {
  const release: { current: () => void } = { current: () => {} }
  return release
})

// An unreachable network mount does not answer until the test lets it go.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    realpath: vi.fn((path: string) =>
      path === STALLED_LINK
        ? new Promise<string>((_resolve, reject) => {
            releaseStalled.current = () =>
              reject(Object.assign(new Error('gone'), { code: 'ENOENT' }))
          })
        : actual.realpath(path)
    )
  }
})

const { resolveLinkedSessionFolder, SessionRootChildLinks } =
  await import('./session-root-child-links')

let tempRoots: string[] = []

afterEach(async () => {
  releaseStalled.current()
  vi.useRealTimers()
  await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })))
  tempRoots = []
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-root-child-links-'))
  tempRoots.push(dir)
  return dir
}

async function linkDir(target: string, path: string): Promise<Dirent> {
  await symlink(target, path, process.platform === 'win32' ? 'junction' : 'dir')
  const entry = (await readdir(dirname(path), { withFileTypes: true })).find(
    (candidate) => candidate.name === basename(path)
  )
  if (!entry) {
    throw new Error(`missing ${path}`)
  }
  return entry
}

describe('resolveLinkedSessionFolder', () => {
  it('gives up on a link whose target does not answer', async () => {
    vi.useFakeTimers()
    const pending = resolveLinkedSessionFolder(STALLED_LINK)

    await vi.advanceTimersByTimeAsync(5_000)

    await expect(pending).resolves.toMatchObject({
      kind: 'unreadable',
      error: { code: 'ETIMEDOUT' }
    })
  })
})

describe('SessionRootChildLinks', () => {
  it('skips a link that an earlier root has under the same name, whichever is walked first', async () => {
    const dir = await tempDir()
    const store = join(dir, 'store')
    const [first, second] = [join(dir, 'first'), join(dir, 'second')]
    await Promise.all([store, first, second].map((path) => mkdir(path)))
    const firstLink = await linkDir(store, join(first, '-Users-ada-shared'))
    const secondLink = await linkDir(store, join(second, '-Users-ada-shared'))
    const links = new SessionRootChildLinks([first, `${second}${sep}`])

    expect(await links.follows(secondLink, join(second, '-Users-ada-shared'))).toBe(false)
    expect(await links.follows(firstLink, join(first, '-Users-ada-shared'))).toBe(true)
  })

  it('follows only the first name when one root links a folder under two names', async () => {
    const dir = await tempDir()
    const store = join(dir, 'store')
    const root = join(dir, 'projects')
    await Promise.all([store, root].map((path) => mkdir(path)))
    const later = await linkDir(store, join(root, '-Users-ada-work'))
    const first = await linkDir(store, join(root, '-Users-ada-alias-work'))
    const links = new SessionRootChildLinks([root])

    expect(await links.follows(later, join(root, '-Users-ada-work'))).toBe(false)
    expect(await links.follows(first, join(root, '-Users-ada-alias-work'))).toBe(true)
    // The workspace pass lists the folder under the name the full scan walks.
    expect(await links.resolve(later, join(root, '-Users-ada-work'))).toEqual({
      kind: 'list',
      path: join(root, '-Users-ada-alias-work')
    })
  })

  it('skips a link that an earlier root has under another name', async () => {
    const dir = await tempDir()
    const store = join(dir, 'store')
    const [first, second] = [join(dir, 'first'), join(dir, 'second')]
    await Promise.all([store, first, second].map((path) => mkdir(path)))
    await linkDir(store, join(first, '-Users-ada-zeta'))
    const secondLink = await linkDir(store, join(second, '-Users-ada-alpha'))

    expect(
      await new SessionRootChildLinks([first, second]).follows(
        secondLink,
        join(second, '-Users-ada-alpha')
      )
    ).toBe(false)
  })

  it('skips a link to a root that is also a child of another root, in either root order', async () => {
    const parent = await tempDir()
    const archive = join(parent, 'archive')
    await mkdir(archive)
    const link = await linkDir(archive, join(parent, '-Work'))

    for (const roots of [
      [parent, archive],
      [archive, parent]
    ]) {
      expect(await new SessionRootChildLinks(roots).resolve(link, join(parent, '-Work'))).toEqual({
        kind: 'skip'
      })
    }
  })
})
