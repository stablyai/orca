import { describe, expect, it } from 'vitest'
import { resolveOrcaInstallIdentity } from './orca-install-identity'

const linux = (
  exePath: string,
  env: NodeJS.ProcessEnv = {},
  linuxPackageType: 'deb' | null = null,
  present: readonly string[] = []
) =>
  resolveOrcaInstallIdentity({
    platform: 'linux',
    isPackaged: true,
    exePath,
    homeDir: '/home/a',
    env,
    linuxPackageType,
    exists: async (path) => present.includes(path)
  })

const APPIMAGE_EXE = '/tmp/.mount_orcaXY/orca-ide'
const PACKAGE_EXE = '/opt/Orca/orca-ide'
const CASK_EXE = '/home/linuxbrew/.linuxbrew/Caskroom/orca-linux/1.4.313/squashfs-root/orca-ide'

describe('Linux install identity', () => {
  it.each([
    ['/home/linuxbrew/.linuxbrew', '/home/linuxbrew/.linuxbrew/bin/brew'],
    // Atomic Fedora (Bazzite, Silverblue) resolves /home through /var/home.
    ['/var/home/linuxbrew/.linuxbrew', '/var/home/linuxbrew/.linuxbrew/bin/brew'],
    ['/home/a/.linuxbrew', '/home/a/.linuxbrew/bin/brew']
  ])('the orca-linux cask under %s is removed with that prefix’s brew', async (prefix, brew) => {
    const exePath = `${prefix}/Caskroom/orca-linux/1.4.313/squashfs-root/orca-ide`
    expect(await linux(exePath)).toMatchObject({
      installKind: 'linux-homebrew',
      removeAppCommand: `${brew} uninstall --cask orca-linux`,
      otherOrcaBuildName: null
    })
  })

  it('an AppImage, a system package and an unpacked copy elsewhere are not the cask', async () => {
    const appImage = '/home/a/Apps/orca-linux.AppImage'
    expect(await linux(APPIMAGE_EXE, { APPIMAGE: appImage })).toMatchObject({
      installKind: 'linux-appimage',
      appPath: appImage
    })
    expect(await linux(PACKAGE_EXE, {}, 'deb')).toMatchObject({
      installKind: 'linux-package'
    })
    expect(await linux('/home/a/Caskroom/orca-linux-old/squashfs-root/orca-ide')).toMatchObject({
      installKind: 'unknown'
    })
  })

  it.each([
    ['/home/linuxbrew/.linuxbrew/Caskroom/orca-linux', {}],
    ['/home/a/.linuxbrew/Caskroom/orca-linux', {}],
    ['/opt/brew/Caskroom/orca-linux', { HOMEBREW_PREFIX: '/opt/brew' }]
  ])('an installed cask at %s keeps the shared hooks for other builds', async (caskroom, env) => {
    const sibling = { otherOrcaBuildName: 'Orca (Homebrew cask)' }
    expect(
      await linux(APPIMAGE_EXE, { ...env, APPIMAGE: '/home/a/o.AppImage' }, null, [caskroom])
    ).toMatchObject({ installKind: 'linux-appimage', ...sibling })
    expect(await linux(PACKAGE_EXE, env, 'deb', [caskroom])).toMatchObject({
      installKind: 'linux-package',
      ...sibling
    })
  })

  it('the cask keeps the shared hooks for an installed system package', async () => {
    expect(await linux(CASK_EXE, {}, null, [PACKAGE_EXE])).toMatchObject({
      installKind: 'linux-homebrew',
      otherOrcaBuildName: 'Orca (system package)'
    })
  })

  it('a system package does not count itself as another build', async () => {
    expect(await linux(PACKAGE_EXE, {}, 'deb', [PACKAGE_EXE])).toMatchObject({
      installKind: 'linux-package',
      otherOrcaBuildName: null
    })
  })
})
