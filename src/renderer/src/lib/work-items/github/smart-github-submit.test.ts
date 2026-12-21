import { expect, it, vi } from 'vitest'
import { lookupSmartGitHubSubmitItem } from './smart-github-submit'

function fixture(number: number) {
  const pending = Promise.withResolvers<null>()
  const workItem = vi.fn(() => Promise.resolve(null)).mockReturnValueOnce(pending.promise)
  const lookup = (wakeWslDistro = false, repoPath = '/fixture/sample-repo') =>
    lookupSmartGitHubSubmitItem({
      repoId: 'fixture-repo',
      repoPath,
      intent: { kind: 'hash-number', number },
      workItem,
      workItemByOwnerRepo: vi.fn(),
      wakeWslDistro
    })
  return { pending, workItem, lookup }
}

it('shares a pending number only within the same project path', async () => {
  const { pending, workItem, lookup } = fixture(11)
  const passive = lookup()
  const submit = lookup(true)
  await lookup(true, '/different')
  expect(workItem).toHaveBeenCalledTimes(2)
  pending.resolve(null)
  await Promise.all([passive, submit])
  expect(workItem).toHaveBeenCalledTimes(2)
})

it('concurrent submits share one waking retry after a stopped distro refuses typing', async () => {
  const { pending, workItem, lookup } = fixture(12)
  const passive = lookup()
  const submits = [lookup(true), lookup(true)]
  expect(workItem).toHaveBeenCalledTimes(1)
  expect(workItem).toHaveBeenNthCalledWith(1, expect.not.objectContaining({ wakeWslDistro: true }))
  pending.reject(new Error("WSL distro 'Fixture' is not running."))
  await expect(passive).rejects.toThrow('not running')
  await expect(Promise.all(submits)).resolves.toEqual([null, null])
  expect(workItem).toHaveBeenCalledTimes(2)
  expect(workItem).toHaveBeenNthCalledWith(2, expect.objectContaining({ wakeWslDistro: true }))
})

it('shares ordinary failures and allows immediate explicit retry', async () => {
  const { pending, workItem, lookup } = fixture(13)
  const both = Promise.allSettled([lookup(), lookup(true)])
  pending.reject(new Error('offline'))
  expect((await both).map((result) => result.status)).toEqual(['rejected', 'rejected'])
  await expect(lookup(true)).resolves.toBeNull()
  expect(workItem).toHaveBeenCalledTimes(2)
})
