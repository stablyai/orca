import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  GitHubPRFile,
  GitHubPRFileContents
} from '#shared/github/pull-requests/pull-request-types'
import * as utf8ByteLimits from '#shared/text/utf8-byte-limits'
import { createPRFileContentCache } from './pr-file-content-cache'
import * as prFileContentSize from './pr-file-content-size'

function makeRequestArgs(path: string) {
  const file: GitHubPRFile = {
    path,
    status: 'modified',
    additions: 10,
    deletions: 2,
    isBinary: false
  }
  return {
    repoPath: '/repo',
    repoId: 'repo-1',
    prNumber: 42,
    file,
    headSha: '1'.repeat(40),
    baseSha: '2'.repeat(40)
  }
}

describe('createPRFileContentCache', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('evicts the oldest asymmetric-overflow entry once surviving sides exceed the 24 MB budget', async () => {
    const survivingSide = 'a'.repeat(6_100_000)
    const payloads = new Map<string, GitHubPRFileContents>([
      [
        'file-1.txt',
        {
          original: '',
          modified: survivingSide,
          originalIsBinary: false,
          modifiedIsBinary: false,
          originalTooLarge: true
        }
      ],
      [
        'file-2.txt',
        {
          original: survivingSide,
          modified: '',
          originalIsBinary: false,
          modifiedIsBinary: false,
          modifiedTooLarge: true
        }
      ],
      [
        'file-3.txt',
        {
          original: '',
          modified: survivingSide,
          originalIsBinary: false,
          modifiedIsBinary: false,
          originalTooLarge: true
        }
      ],
      [
        'file-4.txt',
        {
          original: survivingSide,
          modified: '',
          originalIsBinary: false,
          modifiedIsBinary: false,
          modifiedTooLarge: true
        }
      ]
    ])

    let fetchCount = 0
    vi.stubGlobal('window', {
      api: {
        gh: {
          prFileContents: async ({ path }: { path: string }) => {
            fetchCount += 1
            const payload = payloads.get(path)
            if (!payload) {
              throw new Error(`Unexpected path: ${path}`)
            }
            return payload
          }
        }
      }
    })

    const cache = createPRFileContentCache()
    await cache.load(makeRequestArgs('file-1.txt'))
    await cache.load(makeRequestArgs('file-2.txt'))
    await cache.load(makeRequestArgs('file-3.txt'))
    await cache.load(makeRequestArgs('file-4.txt'))
    expect(fetchCount).toBe(4)

    // 4 x 6.1 MB = 24.4 MB > 24 MB budget, so file-1.txt must have been evicted.
    await cache.load(makeRequestArgs('file-1.txt'))
    expect(fetchCount).toBe(5)
  })

  it('computes entry size once on insert and never rescans UTF-8 strings on warm hits while preserving LRU order', async () => {
    const survivingSide = 'x'.repeat(6_100_000)
    let fetchCount = 0
    vi.stubGlobal('window', {
      api: {
        gh: {
          prFileContents: async ({ path }: { path: string }) => {
            fetchCount += 1
            return {
              original: path === 'file-1.txt' ? 'base-content' : '',
              modified: survivingSide,
              originalIsBinary: false,
              modifiedIsBinary: false
            }
          }
        }
      }
    })

    const sizeSpy = vi.spyOn(prFileContentSize, 'getRetainedPRFileContentsByteCount')
    const utf8Spy = vi.spyOn(utf8ByteLimits, 'getUtf8ByteLength')

    const cache = createPRFileContentCache()
    const file1Args = makeRequestArgs('file-1.txt')
    await cache.load(file1Args)
    expect(fetchCount).toBe(1)
    expect(sizeSpy).toHaveBeenCalledTimes(1)
    expect(utf8Spy).toHaveBeenCalledTimes(2)

    for (let i = 0; i < 10; i += 1) {
      await cache.load(file1Args)
    }
    expect(fetchCount).toBe(1)
    expect(sizeSpy).toHaveBeenCalledTimes(1)
    expect(utf8Spy).toHaveBeenCalledTimes(2)

    for (let i = 0; i < 90; i += 1) {
      await cache.load(file1Args)
    }
    expect(fetchCount).toBe(1)
    expect(sizeSpy).toHaveBeenCalledTimes(1)
    expect(utf8Spy).toHaveBeenCalledTimes(2)

    // Promote file-1.txt after inserting file-2.txt and file-3.txt, then insert file-4.txt so file-2.txt (not file-1.txt) is evicted.
    await cache.load(makeRequestArgs('file-2.txt'))
    await cache.load(makeRequestArgs('file-3.txt'))
    await cache.load(file1Args)
    expect(sizeSpy).toHaveBeenCalledTimes(3)
    expect(utf8Spy).toHaveBeenCalledTimes(6)

    await cache.load(makeRequestArgs('file-4.txt'))
    expect(fetchCount).toBe(4)

    await cache.load(file1Args)
    expect(fetchCount).toBe(4)

    await cache.load(makeRequestArgs('file-2.txt'))
    expect(fetchCount).toBe(5)
  })
})
