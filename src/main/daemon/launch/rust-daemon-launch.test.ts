import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { rustDaemonCandidates } from './rust-daemon-launch'
import { rustSidecarCandidates } from '../../ipc/filesystem/watcher-process/child-lifecycle/parcel-watcher-child-launch'
import {
  resolveDevCheckoutRoot,
  resolveEntryScriptDir
} from '../../worker-threads/worker-thread-entry-path'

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

  it('offers a dev checkout root only to an unpackaged <checkout>/out/main bundle', () => {
    const layout = (moduleDir: string, isPackaged = false) => ({
      isPackaged,
      resourcesPath: undefined,
      moduleDir
    })
    expect(resolveDevCheckoutRoot(layout('/orca-checkout/out/main'))).toBe('/orca-checkout')
    expect(resolveDevCheckoutRoot(layout('/orca-checkout/out/main', true))).toBeNull()
    // orcad installs and app-less children of a packaged app report isPackaged: false.
    expect(resolveDevCheckoutRoot(layout('/home/u/.orca/server/1.2.3'))).toBeNull()
    expect(resolveDevCheckoutRoot(layout('/opt/Orca/resources/app.asar/out/main'))).toBeNull()
    expect(
      rustDaemonCandidates(layout('/home/u/.orca/server/1.2.3')).some((p) => p.includes('native'))
    ).toBe(false)
  })

  it('never derives a script dir from an Electron or relative argv[1]', () => {
    expect(resolveEntryScriptDir('/srv/orcad/orcad.js', false)).toBe('/srv/orcad')
    // Packaged Electron passes user arguments (flags, URLs, opened paths) as argv[1].
    expect(resolveEntryScriptDir('/cloned-repo/README.md', true)).toBeNull()
    expect(resolveEntryScriptDir('--flag', false)).toBeNull()
    expect(resolveEntryScriptDir('.', false)).toBeNull()
    expect(resolveEntryScriptDir('/$bunfs/root/orcad', false)).toBeNull()
    expect(resolveEntryScriptDir('', false)).toBeNull()
  })
})
