// @vitest-environment happy-dom
import { render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { loadWorktreeActivation } from '@/lib/workspace/activation/lazy-worktree-activation'
import { SpaceWindowStatePublisher } from './SpaceWindowStatePublisher'

it('disposing a Space publisher revokes an in-flight reveal before it can seed a tab', async () => {
  const id = 'repo::/a'
  let reveal!: (id: string) => void
  vi.stubGlobal('api', {
    workspaceSpace: {
      publishWindowState: async () => {},
      onWindowStateRequested: () => () => {},
      onRevealWorktree: (receive: typeof reveal) => {
        reveal = receive
        return () => {}
      }
    }
  })
  useAppStore.setState({
    activeView: 'terminal',
    worktreesByRepo: { repo: [makeWorktree({ id, repoId: 'repo' })] }
  })
  try {
    const publisher = render(<SpaceWindowStatePublisher />)
    reveal(id)
    publisher.unmount()
    await loadWorktreeActivation()
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
    expect(useAppStore.getState().tabsByWorktree[id]).toBeUndefined()
  } finally {
    vi.unstubAllGlobals()
    useAppStore.setState(useAppStore.getInitialState(), true)
  }
})
