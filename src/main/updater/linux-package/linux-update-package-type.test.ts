import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'

const host = vi.hoisted(() => ({ dpkgOwnsOrca: false, aptPath: '' }))

vi.mock('electron', () => ({ app: { isPackaged: true } }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof fsPromises>()
  return {
    ...fs,
    access: async (file: string) => {
      if (file !== '/var/lib/dpkg/info/orca-ide.list' || !host.dpkgOwnsOrca) {
        throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      }
    },
    stat: (file: string) => {
      if (file !== '/usr/bin/apt') {
        return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }))
      }
      return fs.stat(host.aptPath)
    }
  }
})

test.runIf(process.platform === 'linux').each([
  { dpkgOwnsOrca: false, aptExecutable: true, external: true },
  { dpkgOwnsOrca: true, aptExecutable: false, external: true },
  { dpkgOwnsOrca: true, aptExecutable: true, external: false }
])('requires dpkg ownership and a trusted executable manager: %j', async (scenario) => {
  vi.resetModules()
  host.dpkgOwnsOrca = scenario.dpkgOwnsOrca
  const resourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
  const root = await mkdtemp(join(tmpdir(), 'orca-linux-ownership-'))
  host.aptPath = join(root, 'apt')
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: root })
  try {
    await writeFile(join(root, 'package-type'), 'deb\n')
    await writeFile(host.aptPath, '', { mode: scenario.aptExecutable ? 0o755 : 0o644 })
    const { probeExternallyManagedLinuxInstall } = await import('./linux-update-package-type')
    await expect(probeExternallyManagedLinuxInstall()).resolves.toBe(scenario.external)
  } finally {
    if (resourcesPath) {
      Object.defineProperty(process, 'resourcesPath', resourcesPath)
    } else {
      Reflect.deleteProperty(process, 'resourcesPath')
    }
    await rm(root, { recursive: true, force: true })
  }
})
