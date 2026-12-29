import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isInMacTemporaryAppCopy } from '#shared/desktop-distribution/macos/mac-temporary-app-copy'
import { removeTreeSync } from '#shared/file-write/windows-transient-lock-removal'
import { CliInstaller } from '../cli-installer'

const TEMPORARY =
  '/private/var/folders/ab/example/T/AppTranslocation/01234567-89AB-CDEF-0123-456789ABCDEF/d/Orca.app/Contents/Resources'

describe.skipIf(process.platform === 'win32')(
  'CLI registration from a macOS temporary copy',
  () => {
    let root: string
    let commandPath: string
    const installer = (): CliInstaller =>
      new CliInstaller({
        platform: 'darwin',
        isPackaged: true,
        resourcesPath: TEMPORARY,
        userDataPath: join(root, 'userData'),
        execPath: join(TEMPORARY, '..', 'MacOS', 'Orca'),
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
    })
    afterEach(() => removeTreeSync(root))

    it('leaves a working link to the installed app untouched', async () => {
      const launcher = join(
        root,
        'Applications',
        'Orca.app',
        'Contents',
        'Resources',
        'bin',
        'orca'
      )
      mkdirSync(join(launcher, '..'), { recursive: true })
      writeFileSync(launcher, '#!/bin/sh\n')
      chmodSync(launcher, 0o755)
      symlinkSync(launcher, commandPath)

      expect(await installer().getStatus()).toMatchObject({
        supported: false,
        state: 'unsupported',
        unsupportedReason: 'temporary_app_copy'
      })
      await expect(installer().install()).rejects.toThrow('temporary copy')
      await installer().remove()
      expect(readlinkSync(commandPath)).toBe(launcher)
    })

    it('recognizes only the folder macOS uses', () => {
      expect(isInMacTemporaryAppCopy(TEMPORARY, 'darwin')).toBe(true)
      expect(isInMacTemporaryAppCopy(TEMPORARY, 'linux')).toBe(false)
      expect(
        isInMacTemporaryAppCopy('/Volumes/AppTranslocation/Tools/Orca.app/Contents', 'darwin')
      ).toBe(false)
    })
  }
)
