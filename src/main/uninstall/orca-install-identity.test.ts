import { describe, expect, it } from 'vitest'
import { resolveOrcaInstallIdentity } from './orca-install-identity'

const linux = (
  exePath: string,
  env: NodeJS.ProcessEnv = {},
  linuxPackageType: 'deb' | null = null
) =>
  resolveOrcaInstallIdentity({
    platform: 'linux',
    isPackaged: true,
    exePath,
    homeDir: '/home/a',
    env,
    linuxPackageType,
    exists: async () => false
  })

describe('Linux install identity', () => {
  it.each([
    '/home/linuxbrew/.linuxbrew/Caskroom/orca-linux/1.4.313/squashfs-root/orca-ide',
    // Atomic Fedora (Bazzite, Silverblue) resolves /home through /var/home.
    '/var/home/linuxbrew/.linuxbrew/Caskroom/orca-linux/1.4.313/squashfs-root/orca-ide',
    '/home/a/.linuxbrew/Caskroom/orca-linux/1.4.313/squashfs-root/orca-ide'
  ])('the orca-linux cask at %s is removed with brew', async (exePath) => {
    expect(await linux(exePath)).toMatchObject({
      installKind: 'linux-homebrew',
      removeAppCommand: 'brew uninstall --cask orca-linux'
    })
  })

  it('an AppImage, a system package and an unpacked copy elsewhere are not the cask', async () => {
    const appImage = '/home/a/Apps/orca-linux.AppImage'
    expect(await linux('/tmp/.mount_orcaXY/orca-ide', { APPIMAGE: appImage })).toMatchObject({
      installKind: 'linux-appimage',
      appPath: appImage
    })
    expect(await linux('/opt/Orca/orca-ide', {}, 'deb')).toMatchObject({
      installKind: 'linux-package'
    })
    expect(await linux('/home/a/Caskroom/orca-linux-old/squashfs-root/orca-ide')).toMatchObject({
      installKind: 'unknown'
    })
  })
})
