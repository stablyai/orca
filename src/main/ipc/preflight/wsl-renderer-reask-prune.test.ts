import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

const sent = vi.hoisted((): unknown[][] => [])
vi.mock('../../browser/hidden-helper-window', () => ({ isHiddenHelperContents: () => false }))
vi.mock('../../window/visibility/main-window-visibility', () => ({
  hasMainWindowBeenShown: () => true,
  isMainWindowVisible: () => true
}))
vi.mock('electron', () => ({
  app: {},
  BaseWindow: {},
  BrowserWindow: {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        isVisible: () => true,
        isMinimized: () => false,
        webContents: { send: (...args: unknown[]) => sent.push(args) }
      }
    ]
  }
}))
const running = vi.hoisted((): { distros: string[] } => ({ distros: [] }))
// The real running-list cache, over a `wsl --list --running` this test answers.
vi.mock('../../wsl/discovery/distro-catalog', async () => {
  const { resolveRunningWslDistros } = await import('../../wsl/discovery/wsl-running-distro-cache')
  type ReadOptions = Parameters<typeof resolveRunningWslDistros>[1]
  return {
    listRunningWslDistrosAsync: (options: ReadOptions) =>
      resolveRunningWslDistros(() => Promise.resolve([...running.distros]), options),
    getCachedWslDistros: () => null,
    hasCachedWslDistros: () => false
  }
})
vi.mock('../../wsl/discovery/wsl-distro-registration-check', () => ({
  isWslDistroKnownUnregistered: () => Promise.resolve(false)
}))

await import('../../window/app-window-routing')
const { broadcastWhenRefusedWslDistroRuns, PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL } =
  await import('./preflight-wsl-refusal-retry')
const { resetRendererReasksForTests } = await import('./wsl-renderer-reask-deferrals')
const { wslDistrosInUseBy } = await import('../filesystem/wsl-distro-still-used')
const { WslDistroStoppedError } = await import('../../wsl/filesystem/wsl-unc-access-gate')
const { disposeWslDeferredRunningRecheck, WSL_DEFERRED_RECHECK_FIRST_MS } =
  await import('../../wsl/discovery/wsl-deferred-running-recheck')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  sent.length = 0
  running.distros = []
})

afterEach(() => {
  resetRendererReasksForTests()
  disposeWslDeferredRunningRecheck()
  vi.useRealTimers()
})

// 300 native repos, each its own project, plus one repo in `wslDistro`; counts every catalog read.
function catalogStore(wslDistro: string): RuntimeStore & { reads: Record<string, number> } {
  const repos = Array.from({ length: 300 }, (_, i) => ({ id: `r${i}`, path: `C:\\work\\app${i}` }))
  repos.push({ id: 'r-wsl', path: `\\\\wsl.localhost\\${wslDistro}\\home\\qa\\repo` })
  const projects = repos.map((repo, i) => ({ id: `p${i}`, sourceRepoIds: [repo.id] }))
  const reads = { getRepos: 0, getProjects: 0 }
  const stub = {
    reads,
    getRepos: () => {
      reads.getRepos++
      return repos.map((repo) => ({ ...repo }))
    },
    getProjects: () => {
      reads.getProjects++
      return projects.map((project) => ({ ...project }))
    },
    getSettings: () => ({}),
    getFolderWorkspaces: () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the prune reads only these lists and settings.
  return stub as unknown as RuntimeStore & { reads: Record<string, number> }
}

it('prunes 30 waits over a 300-project catalog with one catalog read per pass', async () => {
  const store = catalogStore('orca-qa-kept')
  const distros = ['orca-qa-kept', ...Array.from({ length: 9 }, (_, i) => `orca-qa-gone${i}`)]
  for (const distro of distros) {
    for (const key of ['fs-read', 'git-status', 'preflight-refused']) {
      await broadcastWhenRefusedWslDistroRuns(new WslDistroStoppedError(distro), {
        key,
        inUse: wslDistrosInUseBy(store)
      })
    }
  }

  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)

  expect(store.reads).toEqual({ getRepos: 1, getProjects: 1 })
  // Only the distro a project still lives in kept its waits.
  running.distros = distros
  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS * 2)
  expect(sent).toEqual([[PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL, 'orca-qa-kept']])
})

it('keeps the waits when the catalog cannot be read, and still prunes other sources', async () => {
  const broken = catalogStore('orca-qa-any')
  broken.getRepos = () => {
    throw new Error('catalog unavailable')
  }
  const healthy = catalogStore('orca-qa-elsewhere')
  await broadcastWhenRefusedWslDistroRuns(new WslDistroStoppedError('orca-qa-unknown'), {
    key: 'fs-read',
    inUse: wslDistrosInUseBy(broken)
  })
  await broadcastWhenRefusedWslDistroRuns(new WslDistroStoppedError('orca-qa-dropped'), {
    key: 'git-status',
    inUse: wslDistrosInUseBy(healthy)
  })

  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)
  running.distros = ['orca-qa-unknown', 'orca-qa-dropped']
  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS * 2)

  expect(sent).toEqual([[PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL, 'orca-qa-unknown']])
})
