import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { setAppEnvironment, type AppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  agyLaunchIsForeign,
  agySharesHostCredentialInputs
} from './agy-launch-credential-authority'
import { defaultAgyUnifiedLogin } from './native-credential-slot'
import { AGY_HOST_SELECTION } from '../accounts/agy-account-selection'
import { restoreSelectedAntigravityAccount } from '../accounts/native-account-launch'

const HOST = {
  HOME: '/home/u',
  XDG_RUNTIME_DIR: '/run/user/1000',
  DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus,guid=aaaa'
}
// A keyring host, where `/home/me` links to `/home/u`; no other path's real path reads.
const linux = {
  platform: 'linux' as const,
  hostEnv: HOST,
  hostHome: () => '/home/u',
  usesFileStore: async () => false,
  realpath: async (path: string) => {
    if (path === '/home/me' || path === '/home/u') {
      return '/home/u'
    }
    throw new Error('ENOENT')
  }
}
const withBus = (address: string) => ({ ...HOST, DBUS_SESSION_BUS_ADDRESS: address })

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('refuses quota from a different Windows credential store regardless of selector case', () => {
  vi.stubEnv('USERPROFILE', 'C:\\qa')
  for (const flag of [
    'SSH_TTY',
    'SSH_CLIENT',
    'SSH_CONNECTION',
    'WSL_DISTRO_NAME',
    'WSL_INTEROP'
  ]) {
    vi.stubEnv(flag, '')
  }
  expect(agySharesHostCredentialInputs({}, 'C:\\qa', 'win32')).toBe(true)
  expect(agySharesHostCredentialInputs({ ssh_connection: 'fixture' }, 'C:\\qa', 'win32')).toBe(
    false
  )
})

it('reads a launch on the same session bus, however its address is spelled, as the host login', async () => {
  for (const address of [
    'unix:path=/run/user/1000/bus',
    'unix:guid=bbbb,path=/run/user/1000/bus',
    'unix:path=/run/user/1000//bus/',
    'unix:path=%2Frun%2Fuser%2F1000%2Fbus',
    'disabled:'
  ]) {
    expect(await agyLaunchIsForeign(withBus(address), linux)).toBe(false)
  }
  // The runtime folder's bus, with or without a trailing slash, is the explicit socket.
  expect(
    await agyLaunchIsForeign(
      { HOME: '/home/u', XDG_RUNTIME_DIR: '/run/user/1000/' },
      { ...linux, hostEnv: withBus('unix:path=/run/user/1000/bus') }
    )
  ).toBe(false)
  // An address this can't read never turns switching off.
  expect(await agyLaunchIsForeign(withBus('not-an-address'), linux)).toBe(false)
})

it('reads a launch on another session bus, or another fallback order, as another login', async () => {
  expect(await agyLaunchIsForeign(withBus('unix:path=/tmp/dbus-other,guid=bbbb'), linux)).toBe(true)
  expect(
    await agyLaunchIsForeign(withBus('unix:path=/run/user/1000/bus;unix:path=/tmp/a'), {
      ...linux,
      hostEnv: withBus('unix:path=/run/user/1000/bus;unix:path=/tmp/b')
    })
  ).toBe(true)
})

it('reads a home by what it is, not how it is spelled', async () => {
  expect(await agyLaunchIsForeign({ ...HOST, HOME: '/home/u/' }, linux)).toBe(false)
  expect(await agyLaunchIsForeign({ ...HOST, HOME: '/home/me' }, linux)).toBe(false)
  expect(
    await agyLaunchIsForeign(
      { USERPROFILE: 'c:\\users\\u' },
      {
        ...linux,
        platform: 'win32',
        hostHome: () => 'C:\\Users\\U'
      }
    )
  ).toBe(false)
  expect(
    await agyLaunchIsForeign(
      { ...HOST, HOME: '/Users/U' },
      {
        ...linux,
        platform: 'darwin',
        hostHome: () => '/Users/u'
      }
    )
  ).toBe(false)

  expect(await agyLaunchIsForeign({ ...HOST, HOME: '/home/other' }, linux)).toBe(true)
  expect(await agyLaunchIsForeign({ ...HOST, HOME: '/home/U' }, linux)).toBe(true)
  expect(await agyLaunchIsForeign({ ...HOST }, { ...linux, envToDelete: ['HOME'] })).toBe(true)
  expect(
    await agyLaunchIsForeign(
      { UserProfile: 'C:\\Users\\Other' },
      {
        platform: 'win32',
        hostEnv: { USERPROFILE: 'C:\\Users\\U' },
        hostHome: () => 'C:\\Users\\U'
      }
    )
  ).toBe(true)
  expect(
    await agyLaunchIsForeign(
      { USERPROFILE: 'C:\\Users\\U', ssh_connection: '1 2 3' },
      {
        platform: 'win32',
        hostEnv: { USERPROFILE: 'C:\\Users\\U' },
        hostHome: () => 'C:\\Users\\U'
      }
    )
  ).toBe(true)
  expect(
    await agyLaunchIsForeign(
      { USERPROFILE: 'C:\\Users\\U' },
      {
        platform: 'win32',
        hostEnv: { USERPROFILE: 'C:\\Users\\U' },
        hostHome: () => 'C:\\Users\\U',
        envToDelete: ['UserProfile']
      }
    )
  ).toBe(true)
})

it('decides a launch is foreign before anything about saved accounts, even with none selected', async () => {
  const environment: AppEnvironment = {
    getPath: () => '/home/u',
    getAppPath: () => '/app',
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }
  setAppEnvironment(environment)
  const atLaunch = vi.spyOn(AGY_HOST_SELECTION, 'atLaunch')
  expect(await restoreSelectedAntigravityAccount({ HOME: '/home/other' })).toEqual({
    foreign: true
  })
  expect(
    await restoreSelectedAntigravityAccount({ HOME: '/home/u' }, undefined, {
      prefixArgs: ['HOME=/home/other', '/bin/agy']
    })
  ).toEqual({
    foreign: true
  })
  expect(atLaunch).not.toHaveBeenCalled()

  // Explicit wrapper scripts are foreign, while stock script shims and native binaries keep host authority.
  const dir = await mkdtemp(join(tmpdir(), 'orca-agy-wrapper-'))
  try {
    const wrapper = join(dir, 'custom-agy')
    await writeFile(wrapper, '#!/bin/sh\nexec /bin/agy "$@"\n')
    expect(
      await agyLaunchIsForeign(HOST, { ...linux, command: wrapper, explicitCommand: true })
    ).toBe(true)
    expect(await agyLaunchIsForeign(HOST, { ...linux, command: wrapper })).toBe(false)
    expect(
      await agyLaunchIsForeign(HOST, { ...linux, command: process.execPath, explicitCommand: true })
    ).toBe(false)
    expect(
      await agyLaunchIsForeign(
        { USERPROFILE: 'C:\\Users\\U' },
        {
          platform: 'win32',
          hostEnv: { USERPROFILE: 'C:\\Users\\U' },
          hostHome: () => 'C:\\Users\\U',
          command: 'C:\\tools\\custom-agy.cmd',
          explicitCommand: true
        }
      )
    ).toBe(true)
    expect(
      await agyLaunchIsForeign(
        { USERPROFILE: 'C:\\Users\\U' },
        {
          platform: 'win32',
          hostEnv: { USERPROFILE: 'C:\\Users\\U' },
          hostHome: () => 'C:\\Users\\U',
          command: 'C:\\tools\\agy.cmd'
        }
      )
    ).toBe(false)
    expect(
      await agyLaunchIsForeign(
        { USERPROFILE: 'C:\\Users\\U' },
        {
          platform: 'win32',
          hostEnv: { USERPROFILE: 'C:\\Users\\U' },
          hostHome: () => 'C:\\Users\\U',
          command: 'C:\\tools\\agy.exe',
          explicitCommand: true
        }
      )
    ).toBe(false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('follows the host login marker without overriding a personal login choice', async () => {
  const launch = { ...HOST, AGY_UNIFIED_LOGIN: ' ' }
  defaultAgyUnifiedLogin(launch)
  expect(launch.AGY_UNIFIED_LOGIN).toBe('1')
  expect(await agyLaunchIsForeign(launch, linux)).toBe(false)

  const windows = { agy_unified_login: '0' }
  defaultAgyUnifiedLogin(windows, 'win32')
  expect(windows).toEqual({ agy_unified_login: '0' })
})

it('keeps Windows-only login choices out of WSL', () => {
  const guest = { WSLENV: 'OTHER' }
  defaultAgyUnifiedLogin(guest, 'win32')
  expect(guest).toEqual({ AGY_UNIFIED_LOGIN: '1', WSLENV: 'OTHER' })
})
