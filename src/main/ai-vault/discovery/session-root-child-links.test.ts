import type * as FsPromises from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'

const STALLED_LINK = '/Users/ada/.claude/projects/-Volumes-offline-share-project'

// An unreachable network mount never answers; nothing else in this file touches the disk.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    realpath: vi.fn((path: string) =>
      path === STALLED_LINK ? new Promise<string>(() => undefined) : actual.realpath(path)
    )
  }
})

const { LINKED_SESSION_FOLDER_TIMEOUT_MS, resolveLinkedSessionFolder } =
  await import('./session-root-child-links')

afterEach(() => {
  vi.useRealTimers()
})

describe('resolveLinkedSessionFolder', () => {
  it('gives up on a link whose target does not answer', async () => {
    vi.useFakeTimers()
    const pending = resolveLinkedSessionFolder(STALLED_LINK)

    await vi.advanceTimersByTimeAsync(LINKED_SESSION_FOLDER_TIMEOUT_MS)

    await expect(pending).resolves.toMatchObject({
      kind: 'unreadable',
      error: { code: 'ETIMEDOUT' }
    })
  })
})
