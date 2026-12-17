// The mapped-drives IPC skips its classifier when this says no drive can map into a distro.
import { describe, expect, it, vi } from 'vitest'

type WslFacts = {
  installation: 'present' | 'absent' | 'unknown' | null
  registryReadable: boolean
  distros: string[] | null
}
const wsl = vi.hoisted((): WslFacts => ({
  installation: null,
  registryReadable: true,
  distros: null
}))
vi.mock('../discovery/wsl-installation', () => ({
  peekWslInstallation: () => wsl.installation,
  readWslInstallation: async () => wsl.installation,
  wslServiceRegistryReadable: () => wsl.registryReadable
}))
vi.mock('../discovery/distro-catalog', () => ({ getCachedWslDistros: () => wsl.distros }))

import { noWslForMappedDrives } from './wsl-mapped-drive-verification'

type Case = [
  installation: WslFacts['installation'],
  registryReadable: boolean,
  distros: string[] | null,
  noWsl: boolean
]
const DISTRO_CACHES: (string[] | null)[] = [null, [], ['Ubuntu']]

describe('whether a drive here could map into a distro', () => {
  const cases: Case[] = DISTRO_CACHES.flatMap((distros): Case[] => [
    // Installed: a drive may map into WSL, even with a cached empty list (a distro added since).
    ['present', true, distros, false],
    ['present', false, distros, false],
    ['absent', true, distros, true],
    ['absent', false, distros, true],
    // Pending or unknown verdict: a readable registry without the WSL service rules WSL out...
    [null, true, distros, true],
    ['unknown', true, distros, true],
    // ...an unreadable one can't.
    [null, false, distros, false],
    ['unknown', false, distros, false]
  ])
  it.each(cases)(
    'installation %s, registry readable %s, cached distros %j: no WSL is %s',
    (installation, registryReadable, distros, noWsl) => {
      Object.assign(wsl, { installation, registryReadable, distros })
      expect(noWslForMappedDrives()).toBe(noWsl)
    }
  )
})
