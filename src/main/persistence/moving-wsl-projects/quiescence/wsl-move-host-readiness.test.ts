// An automatic move step connects a distro's host only while it runs: a list still naming a distro
// a link just died in may be `wsl --terminate` in progress, and a connect then would boot it again.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroCatalog from '../../../wsl/discovery/distro-catalog'

const wsl = vi.hoisted((): { listed: string[] } => ({ listed: [] }))

// Only wsl.exe is faked: the running-list cache, its anchors and the gate's notes are real.
vi.mock('../../../wsl/discovery/distro-catalog', async (importOriginal) => {
  const { resolveRunningWslDistros } =
    await import('../../../wsl/discovery/wsl-running-distro-cache')
  return {
    ...(await importOriginal<typeof DistroCatalog>()),
    listRunningWslDistrosAsync: (
      options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
    ) => resolveRunningWslDistros(async () => [...wsl.listed], options)
  }
})

import { noteWslDistroMayHaveStopped } from '../../../wsl/discovery/wsl-background-distro-gate'
import { prepareWslMoveHost } from './wsl-move-host-readiness'
import type { WslHostAddResult } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

const platform = process.platform
// The gate's notes and the list cache are module-wide: each test uses its own distro.
let distroId = 0
let distro = ''

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  distro = `Moving${++distroId}`
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.useRealTimers()
})

function hostDeps() {
  let ready = false
  const connect = vi.fn(async () => {
    ready = true
  })
  return {
    connect,
    deps: {
      isHostReady: () => ready,
      removalPending: () => false,
      hasHost: () => true,
      keptDisconnected: () => false,
      connect,
      add: async (): Promise<WslHostAddResult> => ({ ok: true, environmentId: 'unused' })
    }
  }
}

it('does not connect the host of a distro still listed while it stops', async () => {
  const { connect, deps } = hostDeps()
  noteWslDistroMayHaveStopped(distro)
  wsl.listed = [distro]
  // `wsl -t` takes seconds: a list 2 s on still names the distro, and the stop ends at 3 s.
  await vi.advanceTimersByTimeAsync(2_000)
  const prepared = prepareWslMoveHost(deps, distro)
  await vi.advanceTimersByTimeAsync(1_000)
  wsl.listed = []
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await prepared).toBe('not-running')
  expect(connect).not.toHaveBeenCalled()
})

it('connects a running distro without leave to boot it', async () => {
  const { connect, deps } = hostDeps()
  wsl.listed = [distro]
  const prepared = prepareWslMoveHost(deps, distro)
  await vi.advanceTimersByTimeAsync(0)
  expect(await prepared).toBe('ready')
  expect(connect).toHaveBeenCalledWith(distro, { noBoot: true, background: true })
})
