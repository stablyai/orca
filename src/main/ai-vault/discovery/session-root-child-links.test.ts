import type * as FsPromises from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'

const STALLED_LINK = '/Users/ada/.claude/projects/-Volumes-offline-share-project'
const OTHER_LINK = '/Users/ada/.claude/projects/-Volumes-online-share-project'
const OTHER_TARGET = '/Volumes/online-share/project'
const DEAD_LINK = '/Users/ada/.claude/projects/-Volumes-dead-share-'
const releaseStalled = vi.hoisted(() => ({ current: () => {} }))
const deadMount = vi.hoisted(() => {
  const release: (() => void)[] = []
  return { inFlight: 0, peak: 0, release }
})

// An unreachable network mount does not answer until the test lets it go.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    readlink: vi.fn((path: string) =>
      path.startsWith(DEAD_LINK)
        ? Promise.resolve('/Volumes/dead-share')
        : path === STALLED_LINK
          ? Promise.resolve('/Volumes/offline-share/project')
          : path === OTHER_LINK
            ? Promise.resolve(OTHER_TARGET)
            : actual.readlink(path)
    ),
    realpath: vi.fn((path: string) =>
      path.startsWith(DEAD_LINK)
        ? new Promise<string>((_resolve, reject) => {
            deadMount.peak = Math.max(deadMount.peak, ++deadMount.inFlight)
            deadMount.release.push(() => {
              deadMount.inFlight--
              reject(Object.assign(new Error('gone'), { code: 'ENOENT' }))
            })
          })
        : path === STALLED_LINK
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
const { callLinkedTarget, resolveLinkedSessionFolder } = await import('./session-root-child-links')

afterEach(async () => {
  vi.useRealTimers()
  releaseStalled.current()
  // Let released probes settle, and queued ones start and settle, so the next test starts clean.
  for (let round = 0; round < 20; round++) {
    deadMount.release.splice(0).forEach((release) => release())
    await new Promise((resolve) => setImmediate(resolve))
  }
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

  it('never has more than two calls on dead link targets in flight', async () => {
    vi.useFakeTimers()
    const links = Array.from({ length: 6 }, (_, index) => `${DEAD_LINK}${index}`)
    const pending = links.map((link) => resolveLinkedSessionFolder(link))

    await vi.advanceTimersByTimeAsync(5_000)

    expect(deadMount.peak).toBe(2)
    for (const result of await Promise.all(pending)) {
      expect(result).toMatchObject({ kind: 'unreadable', error: { code: 'ETIMEDOUT' } })
    }
  })

  it('does not start queued calls after their callers have stopped waiting', async () => {
    vi.useFakeTimers()
    const links = Array.from({ length: 4 }, (_, index) => `${DEAD_LINK}${index}`)
    const pending = links.map((link) => resolveLinkedSessionFolder(link))
    await vi.advanceTimersByTimeAsync(5_000)
    await Promise.all(pending)

    // The mount answers the two calls that ran; the two still queued must not start now.
    deadMount.release.splice(0).forEach((release) => release())
    await vi.advanceTimersByTimeAsync(0)

    expect(deadMount.inFlight).toBe(0)
  })

  it('does not start a queued call while another call is past its deadline', async () => {
    vi.useFakeTimers()
    void resolveLinkedSessionFolder(`${DEAD_LINK}a`)
    await vi.advanceTimersByTimeAsync(1_000)
    void resolveLinkedSessionFolder(`${DEAD_LINK}b`)
    await vi.advanceTimersByTimeAsync(3_000)
    void resolveLinkedSessionFolder(`${DEAD_LINK}c`)
    await vi.advanceTimersByTimeAsync(1_500)

    // b answers while a is stuck past its deadline; c, queued 1.5s ago, must not start.
    deadMount.release.splice(1, 1)[0]()
    await vi.advanceTimersByTimeAsync(0)

    expect(deadMount.inFlight).toBe(1)
  })

  it('drops a queued call as soon as its caller gives up', async () => {
    vi.useFakeTimers()
    void resolveLinkedSessionFolder(`${DEAD_LINK}a`)
    void resolveLinkedSessionFolder(`${DEAD_LINK}b`)
    // Both slots are taken before c is queued.
    while (deadMount.inFlight < 2) {
      await vi.advanceTimersByTimeAsync(0)
    }
    vi.mocked(realpath).mockClear()
    const controller = new AbortController()
    const queued = callLinkedTarget(
      `${DEAD_LINK}c`,
      () => realpath(`${DEAD_LINK}c`),
      controller.signal
    )
    controller.abort(new Error('cancelled'))
    await expect(queued).rejects.toThrow()

    // a answers within its deadline; the abandoned call must not take its slot.
    deadMount.release.splice(0, 1)[0]()
    await vi.advanceTimersByTimeAsync(0)

    expect(realpath).not.toHaveBeenCalled()
    expect(deadMount.inFlight).toBe(1)
  })
})
