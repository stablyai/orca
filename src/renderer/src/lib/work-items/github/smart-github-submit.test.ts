import { expect, it, vi } from 'vitest'
import { lookupSmartGitHubSubmitItem } from './smart-github-submit'

it('runs a waking submit lookup instead of joining a passive one still in flight (E9)', async () => {
  const workItem = vi.fn((_args: { wakeWslDistro?: boolean }) => new Promise<null>(() => {}))
  const lookup = {
    repoId: 'fixture-repo',
    repoPath: '/fixture/sample-repo',
    intent: { kind: 'hash-number' as const, number: 12 },
    workItem,
    workItemByOwnerRepo: vi.fn()
  }
  void lookupSmartGitHubSubmitItem(lookup)
  void lookupSmartGitHubSubmitItem({ ...lookup, wakeWslDistro: true })
  expect(workItem.mock.calls.map(([args]) => args.wakeWslDistro)).toEqual([undefined, true])
})
