import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  GitHubPRFile,
  GitHubPRFileContents
} from '#shared/github/pull-requests/pull-request-types'
import { createPRFileContentCache } from './pr-file-content-cache'
import {
  PR_FILE_CONTENT_CACHE_MAX_BYTES,
  getPRFileContentsCacheByteCount
} from './pr-file-content-size'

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

  it('drops the pending promise when an oversized resolved payload is rejected from retention', async () => {
    const oversizedPayload: GitHubPRFileContents = {
      original: 'a'.repeat(PR_FILE_CONTENT_CACHE_MAX_BYTES + 1),
      modified: '',
      originalIsBinary: false,
      modifiedIsBinary: false
    }
    const replacementPayload: GitHubPRFileContents = {
      original: 'small-replacement',
      modified: '',
      originalIsBinary: false,
      modifiedIsBinary: false
    }
    const responses = [oversizedPayload, replacementPayload]

    vi.stubGlobal('window', {
      api: {
        gh: {
          prFileContents: async () => {
            const next = responses.shift()
            if (!next) {
              throw new Error('No queued payload remaining')
            }
            return next
          }
        }
      }
    })

    const cache = createPRFileContentCache()
    const args = makeRequestArgs('oversized.txt')

    const first = await cache.load(args)
    expect(first).toBe(oversizedPayload)

    // Oversized payloads are not retained, so the next load must not receive the stale resolved promise.
    const second = await cache.load(args)
    expect(second).toBe(replacementPayload)
  })

  it('sums surviving multibyte UTF-8 bytes on asymmetric overflow and returns 0 for two-sided empty sentinels', () => {
    expect(
      getPRFileContentsCacheByteCount({
        original: '',
        modified: 'é'.repeat(3),
        originalIsBinary: false,
        modifiedIsBinary: false,
        originalTooLarge: true
      })
    ).toBe(6)

    expect(
      getPRFileContentsCacheByteCount({
        original: 'é'.repeat(2),
        modified: '',
        originalIsBinary: false,
        modifiedIsBinary: false,
        modifiedTooLarge: true
      })
    ).toBe(4)

    expect(
      getPRFileContentsCacheByteCount({
        original: '',
        modified: '',
        originalIsBinary: false,
        modifiedIsBinary: false,
        originalTooLarge: true,
        modifiedTooLarge: true
      })
    ).toBe(0)
  })
})
