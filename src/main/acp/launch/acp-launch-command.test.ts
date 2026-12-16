import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DSH_LAUNCH_SPEC } from '../../dsh/dsh-acp-launch-spec'
import { notifyAgentsRefreshedOnHost } from '../../preflight/agents-refreshed-on-host'
import { findHostProgram, resolveAcpLaunchCommandAsync } from './acp-launch-command'
import { prepareAcpLaunch } from './acp-structured-launch-preparation'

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
  it('downgrades to kept-only when a kept agent loses its managed runtime or login prep fails', async () => {
    const prepare = vi.fn(async () => {
      throw new Error('login failed')
    })
    const missingRuntime = await prepareAcpLaunch(
      async () => ({
        command: 'agy',
        env: {},
        spec: { command: 'agy', managedRuntime: { label: 'Antigravity' }, account: { prepare } },
        kept: 'running' as const
      }),
      () => {}
    )
    expect(missingRuntime.kept).toBe('only')
    expect(prepare).not.toHaveBeenCalled()

    const failedLogin = await prepareAcpLaunch(
      async () => ({
        command: '/usr/local/bin/agy',
        env: {},
        spec: { command: 'agy', account: { prepare } },
        kept: 'running' as const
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
          spec: { command: 'agy', account: { prepare } }
        }),
        () => {}
      )
    ).rejects.toThrow('login failed')
  })
})

describe.skipIf(process.platform === 'win32')('a dsh that is another program (#59735)', () => {
  let root: string

  // Walks only this test's folders, so a DSH installed on the machine never answers.
  const resolveCommand = async (name: string, lookup?: { pathEnv?: string | null }) => {
    const dirs = (lookup?.pathEnv ?? '').split(':').filter((dir) => dir.startsWith(root))
    const dir = dirs.find((candidate) => existsSync(join(candidate, name)))
    return dir ? join(dir, name) : name
  }
  const resolve = (PATH: string, env: Record<string, string> = {}) =>
    resolveAcpLaunchCommandAsync(
      DSH_LAUNCH_SPEC,
      { PATH, HOME: join(root, 'home'), ...env },
      { resolveCommand, dataDirectory: null }
    )

  async function folderWith(name: string, script: string): Promise<string> {
    const folder = await mkdtemp(join(root, 'bin-'))
    await writeFile(join(folder, name), script)
    await chmod(join(folder, name), 0o755)
    return folder
  }
  // FreeSurfer ships a Python 2 `dsh`; Python 3 exits 1 on it whatever the arguments.
  const freesurfer = () =>
    folderWith('dsh', '#!/bin/sh\necho "SyntaxError: invalid syntax" >&2\nexit 1\n')

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-dsh-namesake-'))
    await mkdir(join(root, 'home'))
  })
  afterAll(() => rm(root, { recursive: true, force: true }))

  it('is passed over for the DeepSeek Harness found after it', async () => {
    const namesake = await freesurfer()
    const harness = await folderWith('dsh', '#!/bin/sh\necho 0.2.2-rc.5\n')
    expect((await resolve(`${namesake}:${harness}`)).command).toBe(join(harness, 'dsh'))
    // The bare name would be spawned through PATH, which finds the namesake again.
    await expect(resolve(namesake)).rejects.toMatchObject({ reason: 'cliMissing' })
    // A runtime missing from PATH is not the program's own answer, so that file is kept.
    const unrunnable = await folderWith('dsh', '#!/usr/bin/env orca-no-such-runtime\n')
    expect((await resolve(`${namesake}:${unrunnable}:${harness}`)).command).toBe(
      join(unrunnable, 'dsh')
    )
  })

  it('is passed over for a DeepSeek Harness that runs only on the Node beside it', async () => {
    // As a native module built for that Node fails on the one PATH lists first (#10932).
    const harness = await folderWith(
      'dsh',
      '#!/bin/sh\n[ "$(command -v node)" = "$(dirname "$0")/node" ] || exit 1\necho 0.2.2\n'
    )
    await writeFile(join(harness, 'node'), '#!/bin/sh\n', { mode: 0o755 })
    const otherNode = await folderWith('node', '#!/bin/sh\n')
    const PATH = `${await freesurfer()}:${otherNode}:${harness}:/usr/bin:/bin`
    expect((await resolve(PATH)).command).toBe(join(harness, 'dsh'))
  })

  it('is asked again once the environment that made it refuse has changed', async () => {
    const harness = await folderWith('dsh', '#!/bin/sh\n[ -z "$BROKEN" ] || exit 1\necho 0.2.2\n')
    await expect(resolve(harness, { BROKEN: '1' })).rejects.toMatchObject({ reason: 'cliMissing' })
    expect((await resolve(harness)).command).toBe(join(harness, 'dsh'))
  })

  it('is asked again after an agent refresh, as the Node it failed on may have been replaced', async () => {
    const harness = await folderWith('dsh', '#!/bin/sh\n"${0%/*}/node" || exit 1\necho 0.2.2\n')
    await writeFile(join(harness, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    await expect(resolve(harness)).rejects.toMatchObject({ reason: 'cliMissing' })
    // Neither the dsh file nor the environment changes, so nothing else would ask again.
    await writeFile(join(harness, 'node'), '#!/bin/sh\nexit 0\n')
    notifyAgentsRefreshedOnHost()
    expect((await resolve(harness)).command).toBe(join(harness, 'dsh'))
  })
})
