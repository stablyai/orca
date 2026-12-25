import { describe, expect, it, vi } from 'vitest'
import {
  closeProviderProcess,
  rootOnlyProviderClosePolicy,
  type ProviderProcessTree
} from './provider-process-close'

function fakeTree(): ProviderProcessTree & { capture: ReturnType<typeof vi.fn>; reap: ReturnType<typeof vi.fn> } {
  return {
    capture: vi.fn(async () => {}),
    reap: vi.fn(async () => 'exited' as const),
    treeVerdict: 'live'
  }
}

describe('closeProviderProcess exitedRootIsClose', () => {
  it('does not reap descendants of a root that exited before close began (#82056)', async () => {
    const tree = fakeTree()
    const result = await closeProviderProcess({
      child: { pid: 4242, kill: vi.fn() as never, stdin: null },
      exitPromise: Promise.resolve(),
      rootVerdict: () => 'exited',
      policy: { ...rootOnlyProviderClosePolicy(false), exitedRootIsClose: true },
      tree,
      terminateTree: async () => 'exited'
    })
    expect(result).toEqual({ root: 'exited', tree: 'live', selfExit: true })
    expect(tree.capture).not.toHaveBeenCalled()
    expect(tree.reap).not.toHaveBeenCalled()
  })

  it('still reaps the tree when close begins while the root is live', async () => {
    const tree = fakeTree()
    let verdict: 'live' | 'exited' = 'live'
    const result = await closeProviderProcess({
      child: {
        pid: 4242,
        kill: vi.fn() as never,
        stdin: { end: () => { verdict = 'exited' } } as never
      },
      exitPromise: Promise.resolve(),
      rootVerdict: () => verdict,
      policy: { ...rootOnlyProviderClosePolicy(false), exitedRootIsClose: true },
      tree,
      terminateTree: async () => 'exited'
    })
    expect(result.root).toBe('exited')
    expect(tree.reap).toHaveBeenCalled()
  })
})
