import { expect, it, vi } from 'vitest'
import type * as DistroCatalog from './distro-catalog'
import {
  deferUntilWslDistroRunning,
  noteWslDistroMayHaveStopped
} from './wsl-background-distro-gate'
import { releaseWslDistroWorkAfterAct } from './wsl-distro-act-release'
import { resolveRunningWslDistros } from './wsl-running-distro-cache'

const list = vi.hoisted(() => vi.fn<() => Promise<string[]>>())
vi.mock('./distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (options: object) => resolveRunningWslDistros(list, options)
}))

it('runs waiting work although the first list after a possible stop fails', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  list.mockRejectedValueOnce(new Error('made-up list failure')).mockResolvedValue(['made-up'])
  const work = vi.fn()
  deferUntilWslDistroRunning('made-up', 'write', work)
  const actStartedAt = performance.now()
  noteWslDistroMayHaveStopped('made-up', { shellExit: true })
  releaseWslDistroWorkAfterAct('made-up', actStartedAt)
  await vi.waitFor(() => expect(work).toHaveBeenCalled(), 10_000)
})
