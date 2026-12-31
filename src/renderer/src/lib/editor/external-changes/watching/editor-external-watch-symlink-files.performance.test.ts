// @vitest-environment happy-dom
// STA-33588 (PR #70795): unrelated build events probed every plain tab.
import { expect, it, vi } from 'vitest'
import { SymlinkedTabFiles } from './editor-external-watch-symlink-files'

it('does not check ordinary tabs against the changed paths of an unrelated build', async () => {
  const files = new SymlinkedTabFiles()
  const tabs = Array.from({ length: 200 }, (_, index) => ({
    id: `tab-id-${index}`,
    worktreeId: 'wt',
    filePath: `/repo/tab-${index}`,
    relativePath: `tab-${index}`,
    language: 'text',
    isDirty: false,
    mode: 'edit' as const
  }))
  vi.useFakeTimers()
  const resolveSymlinkedFiles = vi.fn(async ({ filePaths }: { filePaths: string[] }) =>
    filePaths.map(() => null)
  )
  vi.stubGlobal('api', { fs: { resolveSymlinkedFiles } })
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
    resolveSymlinkedFiles.mockClear()
    files.withLinkEvents(
      {
        worktreePath: '/repo',
        events: tabs.map(({ filePath }) => ({ kind: 'update', absolutePath: filePath }))
      },
      null
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(resolveSymlinkedFiles.mock.calls.flatMap(([args]) => args.filePaths)).toEqual(
      tabs.map((tab) => tab.filePath)
    )

    const probes = [
      vi.spyOn(Set.prototype, 'has'),
      vi.spyOn(Map.prototype, 'has'),
      vi.spyOn(Map.prototype, 'get')
    ]
    try {
      for (let i = 0; i < 20; i++) {
        files.withLinkEvents(
          { worktreePath: '/repo', events: [{ kind: 'update', absolutePath: `/repo/dist/${i}` }] },
          null
        )
      }
      const tabProbes = probes
        .flatMap((spy) => spy.mock.calls)
        .filter(
          ([key]) =>
            typeof key === 'string' && (key.startsWith('/repo/tab-') || key.startsWith('tab-id-'))
        )
      expect(tabProbes.length).toBe(0)
    } finally {
      for (const spy of probes) {
        spy.mockRestore()
      }
    }
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
