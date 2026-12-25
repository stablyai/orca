import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { on: vi.fn(), off: vi.fn() },
  BaseWindow: { getFocusedWindow: vi.fn(() => null) }
}))

import {
  acceptUserForegroundRequest,
  isBackgroundLaunch,
  isStartHiddenLaunch,
  isWindowlessLaunch,
  resetUserForegroundRequestForTest
} from './foreground-activation-policy'
import { createMacAppActivationHandler } from './macos-app-activation'
import { argvRequestsStartHidden } from '../../../shared/app-lifecycle/launch/background-open-argv'
import {
  getCliLaunchArgs,
  getDirectServeLaunch
} from '../../startup/cli-launch/cli-launch-redirect'

describe('foreground-activation-policy start-hidden and background promotion', () => {
  const originalBackgroundLaunch = process.env.ORCA_BACKGROUND_LAUNCH
  const originalArgv = process.argv.slice()

  afterEach(() => {
    resetUserForegroundRequestForTest()
    if (originalBackgroundLaunch === undefined) {
      delete process.env.ORCA_BACKGROUND_LAUNCH
    } else {
      process.env.ORCA_BACKGROUND_LAUNCH = originalBackgroundLaunch
    }
    process.argv = originalArgv.slice()
  })

  it('recognizes --start-hidden and --minimized argv flags', () => {
    expect(argvRequestsStartHidden(['orca', '--start-hidden'])).toBe(true)
    expect(argvRequestsStartHidden(['orca', '--minimized'])).toBe(true)
    expect(argvRequestsStartHidden(['orca'])).toBe(false)
    expect(isStartHiddenLaunch({}, ['orca', '--start-hidden'])).toBe(true)
    expect(isBackgroundLaunch({}, ['orca', '--start-hidden'])).toBe(true)
    expect(isWindowlessLaunch({}, ['orca', '--minimized'])).toBe(true)
  })

  it('promotes one-shot ORCA_BACKGROUND_LAUNCH and --start-hidden launches on interactive reveal (#31409, #81758)', () => {
    process.env.ORCA_BACKGROUND_LAUNCH = '1'
    process.argv = ['orca', '--start-hidden']
    expect(isWindowlessLaunch()).toBe(true)
    expect(isBackgroundLaunch()).toBe(true)

    acceptUserForegroundRequest()
    expect(isWindowlessLaunch()).toBe(false)
    expect(isBackgroundLaunch()).toBe(false)
    expect(isStartHiddenLaunch()).toBe(false)
  })

  it('never promotes automated E2E headless or orcad sidecar launches', () => {
    acceptUserForegroundRequest({ ORCA_ORCAD_SIDECAR: '1' })
    expect(isWindowlessLaunch({ ORCA_ORCAD_SIDECAR: '1' })).toBe(true)

    acceptUserForegroundRequest({
      ORCA_BACKGROUND_LAUNCH: '1',
      ORCA_E2E_HEADLESS: '1'
    })
    expect(
      isWindowlessLaunch({
        ORCA_BACKGROUND_LAUNCH: '1',
        ORCA_E2E_HEADLESS: '1'
      })
    ).toBe(true)
  })

  it('triggers activation on macOS activate when a hidden main window already exists', () => {
    process.argv = ['orca', '--start-hidden']
    const requestActivation = vi.fn()
    const fakeWindow = { isDestroyed: () => false } as unknown as Electron.BrowserWindow
    const handleActivate = createMacAppActivationHandler({
      getWindow: () => fakeWindow,
      requestActivation
    })

    handleActivate()
    expect(requestActivation).toHaveBeenCalledTimes(1)

    acceptUserForegroundRequest()
    handleActivate()
    expect(requestActivation).toHaveBeenCalledTimes(1)
  })

  it('treats --start-hidden and --minimized as desktop flags during Linux CLI launch detection', () => {
    expect(
      getCliLaunchArgs(['/usr/bin/orca', '--start-hidden'], '/opt/orca/cli.js', {
        platform: 'linux',
        isPackaged: true,
        commandNames: ['doctor', 'serve']
      })
    ).toBeNull()
    expect(
      getDirectServeLaunch(['/usr/bin/orca', '--minimized', 'serve'], {
        platform: 'linux',
        isPackaged: true,
        commandNames: ['doctor', 'serve']
      })?.args
    ).toEqual(['serve'])
  })
})
