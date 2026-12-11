import type * as FsPromises from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'

const STALLED_LINK = '/Users/ada/.claude/projects/-Volumes-offline-share-project'
const OTHER_LINK = '/Users/ada/.claude/projects/-Volumes-online-share-project'
const OTHER_TARGET = '/Volumes/online-share/project'
const releaseStalled = vi.hoisted(() => ({ current: () => {} }))

// An unreachable network mount does not answer until the test lets it go.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    readlink: vi.fn((path: string) =>
      path === STALLED_LINK
        ? Promise.resolve('/Volumes/offline-share/project')
        : path === OTHER_LINK
          ? Promise.resolve(OTHER_TARGET)
          : actual.readlink(path)
    ),
    realpath: vi.fn((path: string) =>
      path === STALLED_LINK
        ? new Promise<string>((_resolve, reject) => {
            releaseStalled.current = () =>
              reject(Object.assign(new Error('gone'), { code: 'ENOENT' }))
          })
        : path === OTHER_LINK
          ? Promise.resolve(OTHER_TARGET)
          : actual.realpath(path)
    )
  }
})

const { realpath } = await import('node:fs/promises')
const { resolveLinkedSessionFolder } = await import('./session-root-child-links')

afterEach(async () => {
  vi.useRealTimers()
  releaseStalled.current()
  // Let the released probe settle so the next test starts with none pending.
  await new Promise((resolve) => setImmediate(resolve))
})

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

  it('starts no other probe while one is past its deadline, and resumes once it settles', async () => {
    vi.useFakeTimers()
    const stalled = resolveLinkedSessionFolder(STALLED_LINK)
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(stalled).resolves.toMatchObject({ kind: 'unreadable' })
    vi.mocked(realpath).mockClear()

    await expect(resolveLinkedSessionFolder(OTHER_LINK)).resolves.toMatchObject({
      kind: 'unreadable',
      error: { code: 'ETIMEDOUT' }
    })
    expect(realpath).not.toHaveBeenCalled()

    releaseStalled.current()
    await vi.advanceTimersByTimeAsync(0)
    await expect(resolveLinkedSessionFolder(OTHER_LINK)).resolves.toEqual({
      kind: 'folder',
      target: OTHER_TARGET
    })
  })
})
