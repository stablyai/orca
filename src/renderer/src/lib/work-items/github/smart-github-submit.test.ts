import { expect, it, vi } from 'vitest'
import { lookupSmartGitHubSubmitItem } from './smart-github-submit'

function fixture(number: number) {
  const pending = Promise.withResolvers<null>()
  const workItem = vi.fn(() => Promise.resolve(null)).mockReturnValueOnce(pending.promise)
  const lookup = (
    wakeWslDistro = false,
    repoPath = '/fixture/sample-repo',
    isCancelled?: () => boolean
  ) =>
    lookupSmartGitHubSubmitItem({
      repoId: 'fixture-repo',
      repoPath,
      intent: { kind: 'hash-number', number },
      workItem,
      workItemByOwnerRepo: vi.fn(),
      wakeWslDistro,
      isCancelled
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
  const cancelled = lookup(true, undefined, () => true)
  const submits = [lookup(true), lookup(true)]
  expect(workItem).toHaveBeenCalledTimes(1)
  expect(workItem).toHaveBeenNthCalledWith(1, expect.not.objectContaining({ wakeWslDistro: true }))
  pending.reject(new Error("WSL distro 'Fixture' is not running."))
  await expect(passive).rejects.toThrow('not running')
  await expect(cancelled).rejects.toThrow('not running')
  await expect(Promise.all(submits)).resolves.toEqual([null, null])
  expect(workItem).toHaveBeenCalledTimes(2)
  expect(workItem).toHaveBeenNthCalledWith(2, expect.objectContaining({ wakeWslDistro: true }))
})

it('retries a failed search once before giving up and allows another explicit attempt', async () => {
  const { pending, workItem, lookup } = fixture(13)
  workItem.mockRejectedValueOnce(new Error('still offline'))
  const both = Promise.allSettled([lookup(), lookup(true), lookup(true)])
  pending.reject(new Error('offline'))
  expect((await both).map((result) => result.status)).toEqual(['rejected', 'rejected', 'rejected'])
  expect(workItem).toHaveBeenCalledTimes(2)
  await expect(lookup(true)).resolves.toBeNull()
  expect(workItem).toHaveBeenCalledTimes(3)
})

it('a cancelled submit cannot wake a distro on a late refusal', async () => {
  const { pending, workItem, lookup } = fixture(14)
  let cancelled = false
  const results = Promise.allSettled([lookup(), lookup(true, undefined, () => cancelled)])
  cancelled = true
  pending.reject(new Error("WSL distro 'Fixture' is not running."))
  expect((await results).map((result) => result.status)).toEqual(['rejected', 'rejected'])
  expect(workItem).toHaveBeenCalledTimes(1)
})
