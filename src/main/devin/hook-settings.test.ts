import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { getDevinConfigPath } from './hook-settings'

const originalXdg = process.env.XDG_CONFIG_HOME

afterEach(() => {
  if (originalXdg === undefined) {
    delete process.env.XDG_CONFIG_HOME
  } else {
    process.env.XDG_CONFIG_HOME = originalXdg
  }
})

it.skipIf(process.platform === 'win32')(
  'reads the Devin config from XDG_CONFIG_HOME like the CLI does',
  () => {
    process.env.XDG_CONFIG_HOME = '/home/dev/.xdg'
    expect(getDevinConfigPath()).toBe(join('/home/dev/.xdg', 'devin', 'config.json'))

    delete process.env.XDG_CONFIG_HOME
    expect(getDevinConfigPath()).toBe(join(homedir(), '.config', 'devin', 'config.json'))
  }
)
