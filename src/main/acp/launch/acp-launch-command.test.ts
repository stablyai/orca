import { describe, expect, it, vi } from 'vitest'
import { findHostProgram } from './acp-launch-command'
import { prepareAcpLaunch } from './acp-structured-launch-preparation'
import type { AcpKeptLaunch, AcpLaunchSpec } from './acp-launch-contract'

describe('findHostProgram', () => {
  it('keeps /mnt/<drive> paths on native Linux', async () => {
    const found = await findHostProgram('agy', { PATH: '/mnt/d/tools/bin:/usr/bin' }, [], {
      guestWindowsDriveMounts: [],
      isWslGuest: false,
      resolveCommand: async (_cmd, opts) => {
        const dirs = (opts?.pathEnv ?? '').split(':')
        return dirs.includes('/mnt/d/tools/bin') ? '/mnt/d/tools/bin/agy' : 'agy'
      }
    })
    expect(found).toBe('/mnt/d/tools/bin/agy')
  })

  it('skips Windows drive mounts in WSL and falls through to a Linux binary', async () => {
    const found = await findHostProgram(
      'agy',
      { PATH: '/mnt/c/Users/dev/bin:/usr/local/bin', WSL_DISTRO_NAME: 'Ubuntu' },
      [],
      {
        guestWindowsDriveMounts: ['/mnt/c'],
        isWslGuest: true,
        resolveCommand: async (_cmd, opts) => {
          const dirs = (opts?.pathEnv ?? '').split(':')
          if (dirs.includes('/mnt/c/Users/dev/bin')) {
            return '/mnt/c/Users/dev/bin/agy'
          }
          return dirs.includes('/usr/local/bin') ? '/usr/local/bin/agy' : 'agy'
        }
      }
    )
    expect(found).toBe('/usr/local/bin/agy')
  })

  it('rejects a /mnt/<drive> binary in a WSL guest without mount metadata', async () => {
    const found = await findHostProgram(
      'agy',
      { PATH: '/mnt/c/Users/dev/bin', WSL_DISTRO_NAME: 'Ubuntu' },
      [],
      {
        guestWindowsDriveMounts: [],
        isWslGuest: true,
        resolveCommand: async () => '/mnt/c/Users/dev/bin/agy'
      }
    )
    expect(found).toBeNull()
  })
})

describe('prepareAcpLaunch with a kept relay', () => {
  const baseSpec = (overrides: Partial<AcpLaunchSpec> = {}): AcpLaunchSpec =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prepareAcpLaunch only reads managedRuntime and account.prepare.
    ({
      agent: 'antigravity',
      command: 'agy',
      account: {},
      ...overrides
    }) as AcpLaunchSpec

  it('downgrades to kept-only when a kept agent loses its managed runtime or login prep fails', async () => {
    const prepare = vi.fn(async () => {
      throw new Error('login failed')
    })
    const missingRuntime = await prepareAcpLaunch(
      async () => ({
        command: 'agy',
        env: {},
        spec: baseSpec({
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prepareAcpLaunch only reads label on throw.
          managedRuntime: { label: 'Antigravity' } as AcpLaunchSpec['managedRuntime'],
          account: { prepare }
        }),
        kept: 'running' as AcpKeptLaunch
      }),
      () => {}
    )
    expect(missingRuntime.kept).toBe('only')
    expect(prepare).not.toHaveBeenCalled()

    const failedLogin = await prepareAcpLaunch(
      async () => ({
        command: '/usr/local/bin/agy',
        env: {},
        spec: baseSpec({ account: { prepare } }),
        kept: 'running' as AcpKeptLaunch
      }),
      () => {}
    )
    expect(failedLogin.kept).toBe('only')
    expect(prepare).toHaveBeenCalledTimes(1)

    await expect(
      prepareAcpLaunch(
        async () => ({
          command: '/usr/local/bin/agy',
          env: {},
          spec: baseSpec({ account: { prepare } })
        }),
        () => {}
      )
    ).rejects.toThrow('login failed')
  })
})
