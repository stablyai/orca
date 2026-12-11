import { rmSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getLaunchAtLoginState,
  setLaunchAtLoginState,
  shouldStartMainWindowMinimized,
  type ElectronLoginItemsAdapter,
  type LaunchAtLoginEnvironment
} from './app-launch-at-login'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  )
})

async function createMacEnvironment() {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'orca-macos-login-'))
  directories.push(root)
  const os = { openAtLogin: false, wasOpenedAtLogin: false, requiresApproval: false }
  const electronLoginItems: ElectronLoginItemsAdapter = {
    getLoginItemSettings: () => ({
      openAtLogin: os.openAtLogin,
      wasOpenedAtLogin: os.wasOpenedAtLogin,
      status: os.requiresApproval
        ? 'requires-approval'
        : os.openAtLogin
          ? 'enabled'
          : 'not-registered'
    }),
    setLoginItemSettings: ({ openAtLogin }) => {
      os.openAtLogin = Boolean(openAtLogin) && !os.requiresApproval
    }
  }
  const environment: LaunchAtLoginEnvironment = {
    platform: 'darwin',
    isPackaged: true,
    execPath: '/Applications/Orca.app/Contents/MacOS/Orca',
    env: {},
    homedir: root,
    userDataPath: path.join(root, 'user-data'),
    electronLoginItems,
    fs: { ...fs }
  }
  return {
    environment,
    os,
    marker: path.join(environment.userDataPath, 'launch-at-login-start-minimized.json')
  }
}

describe('macOS login-item persistence', () => {
  it('persists minimized intent until a login launch and removes it when disabled', async () => {
    const { environment, os, marker } = await createMacEnvironment()
    await setLaunchAtLoginState({ openAtLogin: true, startMinimized: true }, environment)
    expect(JSON.parse(await fs.readFile(marker, 'utf8'))).toEqual({ startMinimized: true })
    expect(await shouldStartMainWindowMinimized([], environment)).toBe(false)
    os.wasOpenedAtLogin = true
    expect(await shouldStartMainWindowMinimized([], environment)).toBe(true)
    await setLaunchAtLoginState({ openAtLogin: false, startMinimized: false }, environment)
    await expect(fs.readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await shouldStartMainWindowMinimized([], environment)).toBe(false)
  })

  it('propagates unreadable marker errors to settings while login startup stays visible', async () => {
    const { environment, os } = await createMacEnvironment()
    os.openAtLogin = true
    os.wasOpenedAtLogin = true
    environment.fs.readFile = async () => {
      throw Object.assign(new Error('denied'), { code: 'EACCES' })
    }
    await expect(getLaunchAtLoginState(environment)).rejects.toMatchObject({ code: 'EACCES' })
    expect(await shouldStartMainWindowMinimized([], environment)).toBe(false)
  })

  it('treats a missing marker as ordinary visible startup', async () => {
    const { environment, os } = await createMacEnvironment()
    os.openAtLogin = true
    const state = await getLaunchAtLoginState(environment)
    expect(state.openAtLogin).toBe(true)
    expect(state.startMinimized).toBe(false)
  })

  it('reports required OS approval and retains the requested minimized mode until approval', async () => {
    const { environment, os, marker } = await createMacEnvironment()
    os.requiresApproval = true
    const state = await setLaunchAtLoginState(
      { openAtLogin: true, startMinimized: true },
      environment
    )
    expect(state).toMatchObject({
      openAtLogin: false,
      startMinimized: false,
      notice: 'requires-approval'
    })
    expect(JSON.parse(await fs.readFile(marker, 'utf8'))).toEqual({ startMinimized: true })
    os.requiresApproval = false
    os.openAtLogin = true
    expect(await getLaunchAtLoginState(environment)).toMatchObject({
      openAtLogin: true,
      startMinimized: true
    })
  })

  it('keeps a later disable authoritative when an earlier marker rename is suspended', async () => {
    const { environment, os, marker } = await createMacEnvironment()
    let releaseRename!: () => void
    let reportRename!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseRename = resolve
    })
    const entered = new Promise<void>((resolve) => {
      reportRename = resolve
    })
    environment.fs.rename = async (...args) => {
      reportRename()
      await gate
      return fs.rename(...args)
    }
    environment.fs.rm = (target, options) => {
      rmSync(target, options)
      return Promise.resolve()
    }
    const enable = setLaunchAtLoginState({ openAtLogin: true, startMinimized: true }, environment)
    await entered
    const disable = setLaunchAtLoginState(
      { openAtLogin: false, startMinimized: false },
      environment
    )
    releaseRename()
    await Promise.all([enable, disable])
    expect(os.openAtLogin).toBe(false)
    await expect(fs.readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
