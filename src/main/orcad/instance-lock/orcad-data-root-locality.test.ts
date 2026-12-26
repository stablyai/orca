import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import { isGvisorGofer9pMount, orcadDataRootIsOnLocalDisk } from './orcad-data-root-locality'

const fsState = vi.hoisted(
  (): {
    statfsType: number | null
    mountInfo: string
    resolvePath: ((path: string) => string) | null
  } => ({
    statfsType: null,
    mountInfo: '',
    resolvePath: null
  })
)

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    statfsSync: (path: NodeFs.PathLike) =>
      fsState.statfsType === null
        ? actual.statfsSync(path)
        : { ...actual.statfsSync('/'), type: fsState.statfsType },
    realpathSync: (path: NodeFs.PathLike) =>
      fsState.resolvePath ? fsState.resolvePath(String(path)) : String(path),
    readFileSync: (path: NodeFs.PathLike, options?: NodeFs.ObjectEncodingOptions) =>
      path === '/proc/self/mountinfo' && fsState.mountInfo
        ? fsState.mountInfo
        : options === undefined
          ? actual.readFileSync(path)
          : actual.readFileSync(path, options)
  }
})

afterEach(() => {
  fsState.statfsType = null
  fsState.mountInfo = ''
  fsState.resolvePath = null
})

let nextMountId = 29
const mount = (fields: string, mountPoint = '/srv/account') =>
  `${nextMountId++} 18 0:41 / ${mountPoint} ${fields}`

describe('gVisor gofer 9p data-root locality', () => {
  it('accepts a data root under a gofer 9p mount with shared fd transport', () => {
    fsState.statfsType = 0x01021997
    fsState.mountInfo = [
      mount('rw - ext4 /dev/sda1 rw', '/'),
      mount('rw,nosuid shared:1 - 9p none rw,trans=fd,rfdno=6,wfdno=6,aname=/,directfs')
    ].join('\n')
    expect(orcadDataRootIsOnLocalDisk('/srv/account/.orca/data', 'linux')).toBe(true)
    expect(isGvisorGofer9pMount('/srv/account/.orca/data', fsState.mountInfo)).toBe(true)
    expect(isGvisorGofer9pMount('/srv/account', fsState.mountInfo)).toBe(true)
  })

  it.each([
    ['a network 9p source', mount('rw - 9p 10.0.0.1:/export rw,trans=fd')],
    ['a 9p mount without fd transport', mount('rw - 9p none rw,trans=virtio')],
    ['a 9p mount missing super options', mount('rw - 9p none')],
    ['a network 9p source carrying trans=fd', mount('rw - 9p //server/share rw,trans=fd')]
  ])('rejects %s', (_why, line) => {
    fsState.statfsType = 0x01021997
    fsState.mountInfo = line
    expect(orcadDataRootIsOnLocalDisk('/srv/account/.orca/data', 'linux')).toBe(false)
    expect(isGvisorGofer9pMount('/srv/account/.orca/data', line)).toBe(false)
  })

  it('uses the deepest mount that covers the data root', () => {
    const goferHome = mount(
      'rw,nosuid shared:1 - 9p none rw,trans=fd,rfdno=6,wfdno=6,aname=/,directfs'
    )
    const remoteNested = mount('rw - 9p 10.0.0.1:/export rw,trans=fd', '/srv/account/.orca')
    expect(
      isGvisorGofer9pMount('/srv/account/.orca/data', [goferHome, remoteNested].join('\n'))
    ).toBe(false)
    expect(isGvisorGofer9pMount('/srv/account/other', [goferHome, remoteNested].join('\n'))).toBe(
      true
    )
  })

  it('ignores a deeper mount hidden by a later ancestor overmount', () => {
    const goferHome = mount(
      'rw,nosuid shared:1 - 9p none rw,trans=fd,rfdno=6,wfdno=6,aname=/,directfs'
    )
    const hiddenGofer = mount(
      'rw,nosuid shared:2 - 9p none rw,trans=fd,rfdno=7,wfdno=7,aname=/,directfs',
      '/srv/account/.orca'
    )
    const remoteOvermount = mount('rw - 9p 10.0.0.1:/export rw,trans=fd')
    expect(
      isGvisorGofer9pMount(
        '/srv/account/.orca/data',
        [goferHome, hiddenGofer, remoteOvermount].join('\n')
      )
    ).toBe(false)

    const laterGofer = mount(
      'rw,nosuid shared:3 - 9p none rw,trans=fd,rfdno=8,wfdno=8,aname=/,directfs',
      '/srv/account/.orca'
    )
    expect(
      isGvisorGofer9pMount(
        '/srv/account/.orca/data',
        [goferHome, remoteOvermount, laterGofer].join('\n')
      )
    ).toBe(true)
  })

  it('lets a later stacked mount at the same path cover the earlier one', () => {
    const goferHome = mount(
      'rw,nosuid shared:1 - 9p none rw,trans=fd,rfdno=6,wfdno=6,aname=/,directfs'
    )
    const remoteStacked = mount('rw - 9p 10.0.0.1:/export rw,trans=fd')
    expect(
      isGvisorGofer9pMount('/srv/account/.orca/data', [goferHome, remoteStacked].join('\n'))
    ).toBe(false)
    expect(
      isGvisorGofer9pMount('/srv/account/.orca/data', [remoteStacked, goferHome].join('\n'))
    ).toBe(true)
  })

  it('uses mount topology before mount ID order for same-path ancestors', () => {
    const networkAboveGofer = '29 30 0:42 / /srv/account rw - 9p 10.0.0.1:/export rw,trans=fd'
    const goferBelowNetwork = '30 18 0:43 / /srv/account rw - 9p none rw,trans=fd'
    for (const mountInfo of [
      [networkAboveGofer, goferBelowNetwork],
      [goferBelowNetwork, networkAboveGofer]
    ]) {
      expect(isGvisorGofer9pMount('/srv/account/.orca/data', mountInfo.join('\n'))).toBe(false)
    }

    const networkBelowGofer = '29 18 0:42 / /srv/account rw - 9p 10.0.0.1:/export rw,trans=fd'
    const goferAboveNetwork = '30 29 0:43 / /srv/account rw - 9p none rw,trans=fd'
    for (const mountInfo of [
      [networkBelowGofer, goferAboveNetwork],
      [goferAboveNetwork, networkBelowGofer]
    ]) {
      expect(isGvisorGofer9pMount('/srv/account/.orca/data', mountInfo.join('\n'))).toBe(true)
    }
  })

  it('resolves symlinks before selecting the covering mount', () => {
    const goferHome = mount(
      'rw,nosuid shared:1 - 9p none rw,trans=fd,rfdno=6,wfdno=6,aname=/,directfs'
    )
    const remoteShare = mount('rw - 9p 10.0.0.1:/export rw,trans=fd', '/mnt/share')
    const mountInfo = [goferHome, remoteShare].join('\n')
    fsState.statfsType = 0x01021997
    fsState.mountInfo = mountInfo
    fsState.resolvePath = (path) =>
      path.startsWith('/srv/account/shared/')
        ? path.replace('/srv/account/shared/', '/mnt/share/')
        : path
    expect(isGvisorGofer9pMount('/mnt/share/data', mountInfo)).toBe(false)
    expect(orcadDataRootIsOnLocalDisk('/srv/account/shared/data', 'linux')).toBe(false)
  })

  it('fails closed when resolving the data root fails', () => {
    const goferHome = mount(
      'rw,nosuid shared:1 - 9p none rw,trans=fd,rfdno=6,wfdno=6,aname=/,directfs'
    )
    fsState.statfsType = 0x01021997
    fsState.mountInfo = goferHome
    fsState.resolvePath = () => {
      throw new Error('ENOENT')
    }
    expect(orcadDataRootIsOnLocalDisk('/srv/account/.orca/data', 'linux')).toBe(false)
  })

  it('decodes escaped mount points', () => {
    const goferHome = mount(
      'rw,nosuid shared:1 - 9p none rw,trans=fd,rfdno=6,wfdno=6,aname=/,directfs',
      '/srv/account\\040work'
    )
    expect(isGvisorGofer9pMount('/srv/account work/.orca', goferHome)).toBe(true)
  })
})
