// @vitest-environment happy-dom
// STA-33588 (PR #70795): unrelated build events probed every plain tab.
import { expect, it, vi } from 'vitest'
import { SymlinkedTabFiles } from './editor-external-watch-symlink-files'

it('does not check ordinary tabs against the changed paths of an unrelated build', async () => {
  const files = new SymlinkedTabFiles()
  const tabs = Array.from({ length: 200 }, (_, index) => ({
    id: String(index),
    worktreeId: 'wt',
    filePath: `/repo/tab-${index}`,
    relativePath: `tab-${index}`,
    language: 'text',
    isDirty: false,
    mode: 'edit' as const
  }))
  vi.useFakeTimers()
  vi.stubGlobal('api', { fs: { resolveSymlinkedFiles: async () => tabs.map(() => null) } })
  try {
    files.sync(tabs, [
      {
        worktreeId: 'wt',
        worktreePath: '/repo',
        runtimeEnvironmentId: null,
        connectionId: undefined
      }
    ])
    await vi.advanceTimersByTimeAsync(0)
    const has = vi.spyOn(Set.prototype, 'has')
    try {
      for (let i = 0; i < 20; i++) {
        files.withLinkEvents(
          { worktreePath: '/repo', events: [{ kind: 'update', absolutePath: `/repo/dist/${i}` }] },
          null
        )
      }
      const probes = has.mock.calls.filter(
        ([key]) => typeof key === 'string' && key.startsWith('/repo/tab-')
      )
      expect(probes.length).toBe(0)
    } finally {
      has.mockRestore()
    }
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
