import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../shared/app-lifecycle/app-environment'
import { getLogsDirectory } from './logs-directory'

const APP_ENV_SLOT = Symbol.for('orca.host.appEnvironment')
let originalAppEnv: AppEnvironment | null = null
let originalXdg: string | undefined

beforeEach(() => {
  originalAppEnv = hasAppEnvironment() ? getAppEnvironment() : null
  originalXdg = process.env.XDG_CONFIG_HOME
  // Plain Node hosts (orcad, the terminal daemon) have no Electron environment.
  Reflect.deleteProperty(globalThis, APP_ENV_SLOT)
})

afterEach(() => {
  if (originalAppEnv) {
    setAppEnvironment(originalAppEnv)
  } else {
    Reflect.deleteProperty(globalThis, APP_ENV_SLOT)
  }
  if (originalXdg === undefined) {
    delete process.env.XDG_CONFIG_HOME
  } else {
    process.env.XDG_CONFIG_HOME = originalXdg
  }
})

describe.skipIf(process.platform !== 'linux')('Linux plain-Node logs directory', () => {
  it('follows an absolute XDG_CONFIG_HOME like Electron userData', () => {
    process.env.XDG_CONFIG_HOME = '/home/dev/.xdg'
    expect(getLogsDirectory()).toBe(join('/home/dev/.xdg', 'Orca', 'logs'))
  })

  it('falls back to ~/.config and ignores a relative XDG_CONFIG_HOME', () => {
    process.env.XDG_CONFIG_HOME = 'relative-xdg'
    expect(getLogsDirectory()).toBe(join(homedir(), '.config', 'Orca', 'logs'))

    delete process.env.XDG_CONFIG_HOME
    expect(getLogsDirectory()).toBe(join(homedir(), '.config', 'Orca', 'logs'))
  })
})
