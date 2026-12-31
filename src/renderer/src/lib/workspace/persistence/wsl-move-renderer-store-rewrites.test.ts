// The window re-applies these at every start, so each store must leave an ordinary Windows project
// alone even when it sits inside a moved workspace's folder.
import { beforeEach, expect, it, vi } from 'vitest'
import type { WslMovePendingRendererRewrite } from '../../../../../shared/wsl-move/wsl-move-renderer-rewrite-types'

// Only a hook reads it; loading the real one takes most of the test's time.
vi.mock('@/store/index', () => ({ useAppStore: {} }))

const QUICK_OPEN = 'orca.quick-open-history.v1'
const PDF = 'orca.pdf.scale-preferences.v1'
const CSV = 'orca.csv.column-widths.v1'
const NOTEBOOKS = 'orca.notebookPythonEnvironments'
const MARKERS = 'orca.wsl-move.renderer-rewrites.v1'

const MOVED = 'app::C:\\trees\\wt'
const MOVED_ON_HOST = 'app::/mnt/c/trees/wt'
const WINDOWS = 'win::C:\\trees\\wt\\tool'
const LOCAL = { executionHostId: 'local', runtimeEnvironmentId: null }
const HOST = { executionHostId: 'runtime:wsl%3AUbuntu', runtimeEnvironmentId: 'wsl:Ubuntu' }

const WINDOWS_PYTHON = { path: 'C:\\trees\\wt\\.venv\\Scripts\\python.exe', name: 'Python' }
const DISTRO_PYTHON = { path: '\\\\wsl.localhost\\Ubuntu\\usr\\bin\\python3', name: 'Python' }

const viewKey = (id: string, env: string, path: string) => JSON.stringify([id, env, null, path])
const before = {
  [QUICK_OPEN]: [
    [JSON.stringify([LOCAL, MOVED, 'c:/trees/wt']), ['a.ts']],
    [JSON.stringify([LOCAL, WINDOWS, 'c:/trees/wt/tool']), ['b.ts']]
  ],
  [PDF]: {
    [viewKey(MOVED, 'local', 'C:\\trees\\wt\\a.pdf')]: 2,
    [viewKey(WINDOWS, 'local', 'C:\\trees\\wt\\tool\\b.pdf')]: 3
  },
  [CSV]: {
    [JSON.stringify([viewKey(WINDOWS, 'local', 'C:\\trees\\wt\\tool\\b.csv'), ','])]: [90]
  },
  [NOTEBOOKS]: {
    'C:\\trees\\wt\\a.ipynb': WINDOWS_PYTHON,
    'C:\\trees\\wt\\linux.ipynb': DISTRO_PYTHON,
    'C:\\trees\\wt\\tool\\b.ipynb': WINDOWS_PYTHON,
    'C:\\other\\c.ipynb': DISTRO_PYTHON
  }
}

const move: WslMovePendingRendererRewrite = {
  migrationId: 'move-1',
  storeIds: [],
  destinationEnvironmentId: 'wsl:Ubuntu',
  destinationHostId: 'runtime:wsl%3AUbuntu',
  distro: 'Ubuntu',
  scopeRepoIds: ['app'],
  scopeFolderWorkspaceIds: [],
  scopeRootPaths: ['/home/me/app', '/mnt/c/trees/wt'],
  mappedDrives: [
    { letter: 'C', share: '\\\\wsl.localhost\\Ubuntu\\mnt\\c', folder: 'C:\\trees\\wt' }
  ]
}

const values = new Map<string, string>()
beforeEach(() => {
  vi.resetModules()
  values.clear()
  for (const [key, value] of Object.entries(before)) {
    values.set(key, JSON.stringify(value))
  }
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value)
  })
  vi.stubGlobal('window', {
    addEventListener: () => {},
    api: { wslMove: { listPendingRendererRewrites: async () => [move] } }
  })
})

const saved = (key: string): unknown => JSON.parse(values.get(key) ?? 'null')

it('adds host copies for the moved workspace only, at the commit and at each later start', async () => {
  for (const _start of ['commit', 'later start']) {
    vi.resetModules()
    values.delete(MARKERS)
    const { runWslMoveRendererStoreRewrites } = await import('./wsl-move-renderer-store-rewrites')
    await runWslMoveRendererStoreRewrites()

    const history = [
      ...before[QUICK_OPEN],
      [JSON.stringify([HOST, MOVED_ON_HOST, '/mnt/c/trees/wt']), ['a.ts']]
    ]
    expect(saved(QUICK_OPEN)).toHaveLength(history.length)
    expect(saved(QUICK_OPEN)).toEqual(expect.arrayContaining(history))
    expect(saved(PDF)).toEqual({
      ...before[PDF],
      [viewKey(MOVED_ON_HOST, 'wsl:Ubuntu', '/mnt/c/trees/wt/a.pdf')]: 2
    })
    expect(saved(CSV)).toEqual(before[CSV])
    // A Windows Python can't run on the host, which picks its own.
    expect(saved(NOTEBOOKS)).toEqual({
      ...before[NOTEBOOKS],
      '/mnt/c/trees/wt/linux.ipynb': { ...DISTRO_PYTHON, path: '/usr/bin/python3' }
    })
  }
})
