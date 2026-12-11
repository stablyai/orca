import type * as FsPromises from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'

const STALLED_LINK = '/Users/ada/.claude/projects/-Volumes-offline-share-project'
const releaseStalled = vi.hoisted(() => ({ current: () => {} }))

// An unreachable network mount does not answer until the test lets it go.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    readlink: vi.fn((path: string) =>
      path === STALLED_LINK
        ? Promise.resolve('/Volumes/offline-share/project')
        : actual.readlink(path)
    ),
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

const { resolveLinkedSessionFolder } = await import('./session-root-child-links')

afterEach(() => {
  releaseStalled.current()
  vi.useRealTimers()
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
})
