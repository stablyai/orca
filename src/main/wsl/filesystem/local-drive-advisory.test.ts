import { it, expect, vi } from 'vitest'
import {
  createLocalDriveAdvisory,
  probeLocalDrive,
  settledDriveLetterKinds
} from './drive-letter-kinds'
it('keeps private locality checks out of the shared cache and never reuses a hint for authorization', async () => {
  const run = vi.fn(async (_script: string) => 'Network').mockResolvedValueOnce('Fixed')
  const deps = { run, now: () => 1 }
  const hint = createLocalDriveAdvisory(deps)
  expect(await hint('D')).toBe(true)
  expect(await probeLocalDrive('D', deps)).toBe(false)
  expect(await hint('D')).toBe(true)
  expect(run.mock.calls[0]?.[0]).not.toMatch(/RemotePath|EnumNetworkDrives/i)
  expect(settledDriveLetterKinds()).toEqual([])
})
