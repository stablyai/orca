import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveServiceCommand } from './serve-app-launcher'

describe('resolveServiceCommand', () => {
  it('rejects a directory launcher and keeps searching PATH for a file', () => {
    const root = mkdtempSync(join(tmpdir(), 'serve-launcher-'))
    const userData = join(root, 'user-data')
    const directoryBin = join(root, 'dir-bin')
    const directoryLauncher = join(directoryBin, 'orca-ide')
    const fileBin = join(root, 'file-bin')
    const fileLauncher = join(fileBin, 'orca-ide')
    const linkBin = join(root, 'link-bin')
    const linkedLauncher = join(linkBin, 'orca-ide')
    mkdirSync(userData)
    mkdirSync(directoryLauncher, { recursive: true })
    mkdirSync(fileBin)
    mkdirSync(linkBin)
    writeFileSync(fileLauncher, '#!/bin/sh\nexit 0\n')
    chmodSync(fileLauncher, 0o755)
    symlinkSync(fileLauncher, linkedLauncher)
    const env = { ORCA_USER_DATA_PATH: userData }

    expect(() => resolveServiceCommand(directoryLauncher, { platform: 'linux', env })).toThrow(
      `--command must be an absolute path to an executable: ${directoryLauncher}`
    )

    expect(
      resolveServiceCommand(null, {
        platform: 'linux',
        env: { ...env, PATH: [directoryBin, fileBin].join(delimiter) }
      })
    ).toBe(fileLauncher)

    expect(
      resolveServiceCommand(null, {
        platform: 'linux',
        env: { ...env, PATH: linkBin }
      })
    ).toBe(linkedLauncher)

    expect(() =>
      resolveServiceCommand(null, {
        platform: 'linux',
        env: { ...env, PATH: directoryBin }
      })
    ).toThrow("Could not find the installed Orca app's `orca-ide` command on PATH.")
  })
})
