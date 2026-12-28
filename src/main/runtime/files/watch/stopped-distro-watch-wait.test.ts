import { expect, it, vi } from 'vitest'
import type * as DistroCatalog from '../../../wsl/discovery/distro-catalog'
import { noteWslDistroWoken } from '../../../wsl/discovery/wsl-background-distro-gate'
import { resolveRunningWslDistros } from '../../../wsl/discovery/wsl-running-distro-cache'
import { waitForStoppedDistro } from './stopped-distro-watch-wait'

const list = vi.hoisted(() => vi.fn<() => Promise<string[]>>())
vi.mock('../../../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (options: object) => resolveRunningWslDistros(list, options)
}))

// A click starts the distro while the watch is being refused: its notice comes before the wait.
it('ends the wait of a watch whose distro started before it began waiting', async () => {
  list.mockResolvedValueOnce([]).mockResolvedValue(['made-up'])
  noteWslDistroWoken('made-up')
  await waitForStoppedDistro('made-up', AbortSignal.timeout(8_000))
  expect(list).toHaveBeenCalledTimes(2)
})

it('asks WSL nothing for a distro nobody started', async () => {
  list.mockClear()
  await expect(waitForStoppedDistro('idle', AbortSignal.timeout(50))).rejects.toThrow()
  expect(list).not.toHaveBeenCalled()
})
