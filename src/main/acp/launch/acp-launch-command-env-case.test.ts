import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KIMI_LAUNCH_SPEC } from '../../kimi/kimi-acp-launch-spec'
import {
  findHostProgram,
  resolveAcpLaunchCommand,
  resolveAcpLaunchCommandAsync
} from './acp-launch-command'

describe('ACP launch command Windows case-insensitive environment lookups', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reads case-varied path and UserProfile in sync and async resolution on win32', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const env = {
      path: 'C:\\tools\\bin',
      UserProfile: 'C:\\Users\\alice'
    }
    const syncResolve = vi.fn((command: string) => command)
    const asyncResolve = vi.fn(async (command: string) => command)

    resolveAcpLaunchCommand(KIMI_LAUNCH_SPEC, env, {
      dataDirectory: null,
      resolveCommand: syncResolve
    })
    await resolveAcpLaunchCommandAsync(KIMI_LAUNCH_SPEC, env, {
      dataDirectory: null,
      resolveCommand: asyncResolve
    })

    const expectedPath = ['C:\\tools\\bin', join('C:\\Users\\alice', '.kimi-code', 'bin')].join(
      delimiter
    )
    expect(syncResolve).toHaveBeenCalledWith('kimi', {
      pathEnv: expectedPath,
      homePath: 'C:\\Users\\alice'
    })
    expect(asyncResolve).toHaveBeenCalledWith('kimi', {
      pathEnv: expectedPath,
      homePath: 'C:\\Users\\alice'
    })
  })

  it('reads case-varied path and UserProfile in findHostProgram on win32 only', async () => {
    const winResolve = vi.fn(async () => '/resolved/tool')
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')

    const found = await findHostProgram(
      'tool',
      { path: '/custom/bin', UserProfile: '/users/alice' },
      ['/install/bin'],
      {
        guestWindowsDriveMounts: [],
        isWslGuest: false,
        resolveCommand: winResolve
      }
    )

    expect(found).toBe('/resolved/tool')
    expect(winResolve).toHaveBeenCalledWith('tool', {
      pathEnv: ['/custom/bin', '/install/bin'].join(delimiter),
      homePath: '/users/alice'
    })

    const linuxResolve = vi.fn(async () => '/resolved/tool')
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')

    await findHostProgram(
      'tool',
      { path: '/custom/bin', UserProfile: '/users/alice' },
      ['/install/bin'],
      {
        guestWindowsDriveMounts: [],
        isWslGuest: false,
        resolveCommand: linuxResolve
      }
    )

    expect(linuxResolve).toHaveBeenCalledWith('tool', {
      pathEnv: '/install/bin'
    })
  })
})
