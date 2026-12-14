import { expect, it } from 'vitest'
import { loadBackgroundGitHubPreview } from './github-background-preview-admission'

it('holds the third background lookup until a permit frees and drops abandoned work', async () => {
  const head = Promise.withResolvers<string>()
  const other = Promise.withResolvers<string>()
  const live = new AbortController()
  const abandoned = new AbortController()
  const started: number[] = []
  const run = (id: number, result: Promise<string>, signal = live.signal) =>
    loadBackgroundGitHubPreview(() => {
      started.push(id)
      return result
    }, signal)

  const first = run(1, head.promise)
  const second = run(2, other.promise)
  const obsolete = run(3, Promise.resolve('obsolete'), abandoned.signal)
  const fourth = run(4, Promise.resolve('fourth'))
  try {
    await Promise.resolve()
    expect(started).toEqual([1, 2])
    abandoned.abort()
    await expect(obsolete).rejects.toHaveProperty('name', 'AbortError')
    head.resolve('first')
    await expect(fourth).resolves.toBe('fourth')
    expect(started).toEqual([1, 2, 4])
  } finally {
    abandoned.abort()
    head.resolve('first')
    other.resolve('second')
    await Promise.allSettled([first, second, obsolete, fourth])
  }
})
