import type * as ChildProcess from 'node:child_process'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const spawnMock = vi.hoisted(() =>
  vi.fn((_command: string, _args: string[], _options: { env?: NodeJS.ProcessEnv }) => ({
    once: vi.fn(),
    unref: vi.fn()
  }))
)
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  spawn: spawnMock
}))

import { launchOrcaApp } from './launch'

describe('launchOrcaApp', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    spawnMock.mockClear()
  })

  it('keeps the WSL bridge caller context out of the app and its terminals', () => {
    vi.stubEnv('ORCA_OPEN_COMMAND', '')
    vi.stubEnv('ORCA_APP_EXECUTABLE', '/opt/orca/orca')
    vi.stubEnv('ORCA_USER_DATA_PATH', '/tmp/orca-launch-test-profile')
    vi.stubEnv('ORCA_CLI_CWD', '/home/me/repo')
    vi.stubEnv('ORCA_CLI_WSL_DISTRO', 'Ubuntu')

    launchOrcaApp()

    expect(spawnMock).toHaveBeenCalledTimes(1)
    const { env } = spawnMock.mock.calls[0][2]
    expect(env).not.toHaveProperty('ORCA_CLI_CWD')
    expect(env).not.toHaveProperty('ORCA_CLI_WSL_DISTRO')
    expect(env?.ORCA_USER_DATA_PATH).toBe(resolve('/tmp/orca-launch-test-profile'))
  })
})
