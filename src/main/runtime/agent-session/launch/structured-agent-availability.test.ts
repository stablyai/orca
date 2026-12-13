import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { resolveAcpVersionedSpec } from '../../../acp/launch/acp-launch-version'
import { DSH_LAUNCH_SPEC } from '../../../dsh/dsh-acp-launch-spec'
import { installedStructuredChatAgents } from './structured-agent-availability'

const host = vi.hoisted((): { env: Record<string, string> } => ({ env: {} }))

vi.mock('../environment/structured-agent-shell-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hostShellEnvironment: async () => host.env
}))
vi.mock('../../../orca-profiles/profile-storage-paths', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getProfileUserDataPath: () => host.env.HOME
}))

const runtime = {
  requireStore: () => ({ getSettings: () => ({ nativeChatInheritShellEnvironment: true }) })
}

const installedDsh = () => installedStructuredChatAgents(runtime, { onlyAgent: 'dsh' })

describe.skipIf(process.platform === 'win32')('a dsh on PATH that is another program', () => {
  let root: string

  async function hostWithDsh(script: string): Promise<string> {
    const bin = await mkdtemp(join(root, 'bin-'))
    const dsh = join(bin, 'dsh')
    await writeFile(dsh, script)
    await chmod(dsh, 0o755)
    host.env = { PATH: `${bin}:/usr/bin:/bin`, HOME: join(root, 'home') }
    return dsh
  }

  const launch = (command: string) =>
    resolveAcpVersionedSpec(
      { spec: DSH_LAUNCH_SPEC, command, prefixArgs: [], env: host.env },
      { readOnly: false, toolFree: false },
      { cwd: root, chat: 'chat-1', wantVersion: false }
    )

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-dsh-namesake-'))
    await mkdir(join(root, 'home'))
  })
  afterAll(() => rm(root, { recursive: true, force: true }))

  it('is neither listed as DeepSeek Harness nor launched as it (#59735)', async () => {
    // FreeSurfer ships a Python 2 `dsh`; Python 3 exits 1 on it whatever the arguments.
    const namesake = await hostWithDsh(
      '#!/bin/sh\necho "SyntaxError: invalid syntax" >&2\nexit 1\n'
    )
    expect(await installedDsh()).toEqual([])
    await expect(launch(namesake)).rejects.toMatchObject({ reason: 'cliMissing' })

    const real = await hostWithDsh('#!/bin/sh\necho 0.2.2-rc.5\n')
    expect(await installedDsh()).toEqual(['dsh'])
    expect((await launch(real)).launchedVersion).toBe('0.2.2-rc.5')

    // Its runtime missing from PATH is not the program's own answer.
    await hostWithDsh('#!/usr/bin/env orca-no-such-runtime\n')
    expect(await installedDsh()).toEqual(['dsh'])

    // A refusal the environment caused (a bad NODE_OPTIONS, say) ends when that environment does.
    await hostWithDsh('#!/bin/sh\n[ -n "$BROKEN_RUNTIME" ] && exit 9\necho 0.2.2-rc.5\n')
    const repaired = host.env
    host.env = { ...repaired, BROKEN_RUNTIME: '1' }
    expect(await installedDsh()).toEqual([])
    host.env = repaired
    expect(await installedDsh()).toEqual(['dsh'])
  })
})
