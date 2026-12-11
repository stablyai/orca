import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getLaunchAtLoginState,
  setLaunchAtLoginState,
  type LaunchAtLoginEnvironment
} from './app-launch-at-login'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function createEnvironment(): Promise<LaunchAtLoginEnvironment> {
  const root = await mkdtemp(path.join(tmpdir(), 'orca-linux-autostart-'))
  directories.push(root)
  return {
    platform: 'linux',
    isPackaged: true,
    execPath: '/opt/Orca/orca-ide',
    env: { XDG_CONFIG_HOME: path.join(root, 'user'), XDG_CONFIG_DIRS: path.join(root, 'system') },
    homedir: path.join(root, 'home'),
    userDataPath: path.join(root, 'data'),
    electronLoginItems: {
      getLoginItemSettings: () => ({ openAtLogin: false }),
      setLoginItemSettings: () => {
        throw new Error('Linux autostart must not write native login items.')
      }
    },
    fs
  }
}

async function writeEntry(config: string, content: string): Promise<string> {
  const dir = path.join(config, 'autostart')
  await mkdir(dir, { recursive: true })
  const filename = path.join(dir, 'orca-ide.desktop')
  await writeFile(filename, content)
  return filename
}

describe.skipIf(process.platform === 'win32')(
  'Linux autostart precedence and executable eligibility',
  () => {
    it('masks the highest priority system entry when disabling without changing system files', async () => {
      const env = await createEnvironment()
      const first = env.env.XDG_CONFIG_DIRS!
      const second = `${first}-secondary`
      env.env = { ...env.env, XDG_CONFIG_DIRS: `${first}:${second}` }
      const firstContent = '[Desktop Entry]\nType=Application\nExec="/opt/Orca/orca-ide"\n'
      const secondContent =
        '[Desktop Entry]\nType=Application\nExec="/opt/Orca/orca-ide" --orca-start-minimized\n'
      const firstFile = await writeEntry(first, firstContent)
      const secondFile = await writeEntry(second, secondContent)

      expect(await getLaunchAtLoginState(env)).toMatchObject({
        openAtLogin: true,
        startMinimized: false
      })
      expect(
        await setLaunchAtLoginState({ openAtLogin: false, startMinimized: false }, env)
      ).toMatchObject({ openAtLogin: false, startMinimized: false })
      expect(
        await readFile(path.join(env.env.XDG_CONFIG_HOME!, 'autostart', 'orca-ide.desktop'), 'utf8')
      ).toContain('Hidden=true\n')
      expect(await readFile(firstFile, 'utf8')).toBe(firstContent)
      expect(await readFile(secondFile, 'utf8')).toBe(secondContent)
      expect(
        await setLaunchAtLoginState({ openAtLogin: true, startMinimized: true }, env)
      ).toMatchObject({ openAtLogin: true, startMinimized: true })
    })

    it('treats a missing absolute TryExec as off and enables it only when executable', async () => {
      const env = await createEnvironment()
      const executable = path.join(env.homedir, 'Orca.AppImage')
      await writeEntry(
        env.env.XDG_CONFIG_HOME!,
        `[Desktop Entry]\nType=Application\nExec="/opt/Orca/orca-ide"\nTryExec=${executable}\n`
      )
      expect(await getLaunchAtLoginState(env)).toMatchObject({ openAtLogin: false })
      await mkdir(executable, { recursive: true })
      expect(await getLaunchAtLoginState(env)).toMatchObject({ openAtLogin: false })
      await rm(executable, { recursive: true })
      await writeFile(executable, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      expect(await getLaunchAtLoginState(env)).toMatchObject({ openAtLogin: true })
    })

    it('resolves a named TryExec against the supplied PATH rather than the host PATH', async () => {
      const env = await createEnvironment()
      const bin = path.join(env.homedir, 'bin')
      env.env = { ...env.env, PATH: bin }
      await writeEntry(
        env.env.XDG_CONFIG_HOME!,
        '[Desktop Entry]\nType=Application\nExec="/opt/Orca/orca-ide"\nTryExec=orca-login-fixture\n'
      )
      expect(await getLaunchAtLoginState(env)).toMatchObject({ openAtLogin: false })
      await mkdir(bin, { recursive: true })
      await writeFile(path.join(bin, 'orca-login-fixture'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      expect(await getLaunchAtLoginState(env)).toMatchObject({ openAtLogin: true })
    })

    it('keeps the later disable when an earlier enable is paused before its rename', async () => {
      const env = await createEnvironment()
      env.env = { ...env.env, XDG_CONFIG_DIRS: 'relative-directory-is-ignored' }
      const gate = Promise.withResolvers<void>()
      const reachedRename = Promise.withResolvers<void>()
      env.fs = {
        ...fs,
        rename: async (from, to) => {
          reachedRename.resolve()
          await gate.promise
          await fs.rename(from, to)
        },
        rm: async (filename, options) => rmSync(filename, options)
      }
      const enabling = setLaunchAtLoginState({ openAtLogin: true, startMinimized: true }, env)
      await reachedRename.promise
      const disabling = setLaunchAtLoginState({ openAtLogin: false, startMinimized: false }, env)
      await setImmediate()
      gate.resolve()
      await Promise.all([enabling, disabling])

      expect(await getLaunchAtLoginState(env)).toMatchObject({
        openAtLogin: false,
        startMinimized: false
      })
      await expect(
        fs.stat(path.join(env.env.XDG_CONFIG_HOME!, 'autostart', 'orca-ide.desktop'))
      ).rejects.toMatchObject({ code: 'ENOENT' })
    })
  }
)
