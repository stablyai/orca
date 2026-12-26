import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DSH_LAUNCH_SPEC } from '../../dsh/dsh-acp-launch-spec'
import { resolveAcpLaunchCommand } from './acp-launch-command'

describe.skipIf(process.platform === 'win32')('a dsh that is another program (#59735)', () => {
  let root: string

  // Walks only this test's folders, so a DSH installed on the machine never answers.
  const resolveCommand = async (name: string, lookup?: { pathEnv?: string | null }) => {
    const dirs = (lookup?.pathEnv ?? '').split(':').filter((dir) => dir.startsWith(root))
    const dir = dirs.find((candidate) => existsSync(join(candidate, name)))
    return dir ? join(dir, name) : name
  }
  const resolve = (PATH: string) =>
    resolveAcpLaunchCommand(
      DSH_LAUNCH_SPEC,
      { PATH, HOME: join(root, 'home') },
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
})
