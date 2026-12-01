import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { rustDaemonCandidates } from './rust-daemon-launch'
import { rustSidecarCandidates } from '../../ipc/filesystem/watcher-process/child-lifecycle/parcel-watcher-child-launch'

describe('native helper binary candidate resolution', () => {
  it('never includes process.cwd() and omits dev native/ paths in packaged builds', () => {
    const packagedLayout = {
      isPackaged: true,
      resourcesPath: '/opt/Orca/resources',
      moduleDir: '/opt/Orca/resources/app.asar/out/main'
    }
    const devLayout = {
      isPackaged: false,
      resourcesPath: undefined,
      moduleDir: '/orca-checkout/out/main'
    }

    for (const getCandidates of [rustDaemonCandidates, rustSidecarCandidates]) {
      const packaged = getCandidates(packagedLayout)
      expect(packaged.some((p) => p.startsWith(resolve(process.cwd(), 'native')))).toBe(false)
      expect(packaged.some((p) => p.includes('/native/'))).toBe(false)

      const dev = getCandidates(devLayout)
      expect(dev.some((p) => p.startsWith(resolve(process.cwd(), 'native')))).toBe(false)
      expect(dev.some((p) => p.startsWith('/orca-checkout/native/'))).toBe(true)
    }
  })
})
