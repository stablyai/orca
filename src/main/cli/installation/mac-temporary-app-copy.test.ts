import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTreeSync } from '#shared/file-write/windows-transient-lock-removal'
import { CliInstaller } from '../cli-installer'
import { getBundledLauncherPath } from '../packaged-assets/bundled-cli-launcher-path'
import { locateInstalledMacApp } from '../packaged-assets/mac-installed-resources-path'

describe.skipIf(process.platform === 'win32')(
  'CLI registration from a macOS temporary copy',
  () => {
    let root: string
    let commandPath: string
    let temporary: string

    function app(bundle: string): string {
      const bin = join(bundle, 'Contents', 'Resources', 'bin')
      mkdirSync(bin, { recursive: true })
      writeFileSync(join(bin, 'orca'), '#!/bin/sh\n')
      chmodSync(join(bin, 'orca'), 0o755)
      return join(bundle, 'Contents', 'Resources')
    }
    const locate = (folder: string): Promise<void> =>
      locateInstalledMacApp(
        temporary,
        async () =>
          `/dev/disk1 on / (apfs, local)\n${join(root, folder, 'Orca.app')} on ${join(root, 'AppTranslocation', 'EXAMPLE-ID')} (nullfs, local, read-only)\n`
      )
    const installer = (resourcesPath: string): CliInstaller =>
      new CliInstaller({
        platform: 'darwin',
        isPackaged: true,
        resourcesPath,
        userDataPath: join(root, 'userData'),
        execPath: join(resourcesPath, '..', 'MacOS', 'Orca'),
        appPath: root,
        homePath: root,
        processPathEnv: join(root, 'bin'),
        defaultMacCommandPath: commandPath,
        privilegedRunner: async () => {
          throw new Error('unexpected privileged write')
        }
      })

    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'orca-temporary-copy-'))
      mkdirSync(join(root, 'bin'))
      commandPath = join(root, 'bin', 'orca')
      temporary = app(join(root, 'AppTranslocation', 'EXAMPLE-ID', 'd', 'Orca.app'))
    })
    afterEach(() => removeTreeSync(root))

    it('keeps a link to the installed app it was copied from', async () => {
      const installed = app(join(root, 'Applications', 'Orca.app'))
      const launcher = join(installed, 'bin', 'orca')
      symlinkSync(launcher, commandPath)
      await locate('Applications')

      const status = await installer(temporary).getStatus()
      expect(status).toMatchObject({ state: 'installed', launcherPath: launcher })
      await installer(temporary).install()
      expect(readlinkSync(commandPath)).toBe(launcher)
    })

    it('registers and repairs the command with the lasting path', async () => {
      const launcher = join(app(join(root, 'Example Apps', 'Orca.app')), 'bin', 'orca')
      await locate('Example Apps')

      await installer(temporary).install()
      expect(readlinkSync(commandPath)).toBe(launcher)

      unlinkSync(commandPath)
      symlinkSync(join(temporary, 'bin', 'orca'), commandPath)
      expect((await installer(temporary).getStatus()).state).toBe('stale')
      await installer(temporary).install()
      expect(readlinkSync(commandPath)).toBe(launcher)
    })

    it('leaves a link to another working installed Orca alone', async () => {
      app(join(root, 'Downloads', 'Orca.app'))
      const other = join(app(join(root, 'Applications', 'Orca.app')), 'bin', 'orca')
      symlinkSync(other, commandPath)
      await locate('Downloads')

      expect((await installer(temporary).getStatus()).state).toBe('installed')
      await installer(temporary).install()
      expect(readlinkSync(commandPath)).toBe(other)

      chmodSync(other, 0o644)
      expect((await installer(temporary).getStatus()).state).toBe('stale')
    })

    it('writes and hands out no temporary path when the installed app is unknown', async () => {
      await expect(installer(temporary).install()).rejects.toThrow()
      expect(existsSync(commandPath)).toBe(false)
      expect(getBundledLauncherPath('darwin', temporary)).toBeNull()
    })
  }
)
