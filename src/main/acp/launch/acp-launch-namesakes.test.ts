import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/acp/antigravity-acp-launch-spec'
import * as agySelection from '../../antigravity/accounts/agy-account-selection'
import { DSH_LAUNCH_SPEC } from '../../dsh/dsh-acp-launch-spec'
import {
  onManagedAgentUse,
  rememberManagedAgentRelease
} from '../../managed-agent-cli/managed-agent-cli-registry'
import * as loginShellEnv from '../../shell-environment/login-shell-environment'
import { acpHostBackendInput, resolveAcpLaunchCommand } from './acp-launch-command'
import { checkAcpLaunchVersion } from './acp-launch-version'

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

describe.skipIf(process.platform === 'win32')(
  'Antigravity managed copy fallback and login mark rule',
  () => {
    let root: string
    let managedFolder: string
    let managedBin: string

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), 'orca-agy-choice-'))
      managedFolder = join(root, 'agent-runtimes', 'antigravity-cli', '1.6.7')
      await mkdir(managedFolder, { recursive: true })
      managedBin = join(managedFolder, 'agy')
      await writeFile(managedBin, '#!/bin/sh\necho "1.6.7"\n', { mode: 0o755 })
    })

    afterEach(() => {
      rememberManagedAgentRelease('antigravity', null)
      onManagedAgentUse(() => {})
      vi.restoreAllMocks()
    })

    afterAll(() => rm(root, { recursive: true, force: true }))

    it('uses Orca copy when no own agy exists and keeps any own agy or Command setting', async () => {
      const used: string[] = []
      onManagedAgentUse((agent) => used.push(agent))
      const emptyDir = await mkdtemp(join(root, 'empty-bin-'))
      const emptyHome = await mkdtemp(join(root, 'empty-home-'))

      // No own agy and no managed copy -> bare command (shows Install card).
      expect(
        (
          await resolveAcpLaunchCommand(
            ANTIGRAVITY_LAUNCH_SPEC,
            { PATH: emptyDir, HOME: emptyHome },
            { dataDirectory: root }
          )
        ).command
      ).toBe('agy')
      expect(
        (
          await acpHostBackendInput(
            ANTIGRAVITY_LAUNCH_SPEC,
            { PATH: emptyDir, HOME: emptyHome },
            root,
            {}
          )
        )?.command
      ).toBe('agy')

      // No own agy + managed copy installed -> Orca's copy wins for launch and host backend input.
      rememberManagedAgentRelease('antigravity', managedFolder)
      expect(
        (
          await resolveAcpLaunchCommand(
            ANTIGRAVITY_LAUNCH_SPEC,
            { PATH: emptyDir, HOME: emptyHome },
            { dataDirectory: root }
          )
        ).command
      ).toBe(managedBin)
      expect(used).toEqual(['antigravity'])
      expect(
        (
          await acpHostBackendInput(
            ANTIGRAVITY_LAUNCH_SPEC,
            { PATH: emptyDir, HOME: emptyHome },
            root,
            {}
          )
        )?.command
      ).toBe(managedBin)

      // Any own agy, even an old one, stays on own agy (same rule as Claude and Codex).
      const binDir = await mkdtemp(join(root, 'own-bin-'))
      const oldOwnBin = join(binDir, 'agy')
      const customBin = join(binDir, 'custom-agy')
      await writeFile(oldOwnBin, '#!/bin/sh\necho "1.5.10"\n', { mode: 0o755 })
      await writeFile(customBin, '#!/bin/sh\necho "1.6.0"\n', { mode: 0o755 })

      expect(
        (
          await resolveAcpLaunchCommand(
            ANTIGRAVITY_LAUNCH_SPEC,
            { PATH: binDir, HOME: emptyHome },
            { dataDirectory: root }
          )
        ).command
      ).toBe(oldOwnBin)
      expect(
        (
          await acpHostBackendInput(
            ANTIGRAVITY_LAUNCH_SPEC,
            { PATH: binDir, HOME: emptyHome },
            root,
            {}
          )
        )?.command
      ).toBe(oldOwnBin)

      // Explicit Command setting always wins.
      expect(
        (
          await resolveAcpLaunchCommand(
            ANTIGRAVITY_LAUNCH_SPEC,
            { PATH: binDir, HOME: emptyHome },
            {
              commandSettings: { agentCmdOverrides: { antigravity: customBin } },
              dataDirectory: root
            }
          )
        ).command
      ).toBe(customBin)
    })

    it('hands login-shell capture status with the launch choice so fallback never marks private logins ready', async () => {
      rememberManagedAgentRelease('antigravity', managedFolder)
      const note = vi.spyOn(agySelection, 'noteAgyVersion').mockImplementation(() => {})
      const emptyDir = await mkdtemp(join(root, 'mark-empty-bin-'))
      const emptyHome = await mkdtemp(join(root, 'mark-empty-home-'))
      const read = async () => ({ version: '1.6.7' })

      // Fallback login-shell reading chooses Orca's copy with mayMarkPrivateLoginReady: false.
      const fallbackCapture = await loginShellEnv.captureLoginShellEnvironment({
        shellOverride: null,
        env: { PATH: emptyDir, HOME: emptyHome }
      })
      expect(fallbackCapture.status).toBe('fallback')
      const fallbackEnv: Record<string, string> = { PATH: emptyDir, HOME: emptyHome }
      loginShellEnv.inheritLoginShellCaptureStatus(fallbackCapture.env, fallbackEnv)
      const fallbackChoice = await resolveAcpLaunchCommand(ANTIGRAVITY_LAUNCH_SPEC, fallbackEnv, {
        dataDirectory: root
      })
      expect(fallbackChoice.command).toBe(managedBin)
      expect(fallbackChoice.mayMarkPrivateLoginReady).toBe(false)
      await checkAcpLaunchVersion(
        ANTIGRAVITY_LAUNCH_SPEC,
        {
          command: fallbackChoice.command,
          prefixArgs: [],
          cwd: root,
          env: fallbackEnv,
          mayMarkPrivateLoginReady: fallbackChoice.mayMarkPrivateLoginReady
        },
        true,
        read
      )
      expect(note).not.toHaveBeenCalled()

      // Captured login-shell reading allows Orca's copy to mark private logins ready.
      const capturedChoice = await resolveAcpLaunchCommand(
        ANTIGRAVITY_LAUNCH_SPEC,
        { PATH: emptyDir, HOME: emptyHome },
        { dataDirectory: root }
      )
      expect(capturedChoice.mayMarkPrivateLoginReady).toBe(true)
      await checkAcpLaunchVersion(
        ANTIGRAVITY_LAUNCH_SPEC,
        {
          command: capturedChoice.command,
          prefixArgs: [],
          cwd: root,
          env: { PATH: emptyDir, HOME: emptyHome },
          mayMarkPrivateLoginReady: capturedChoice.mayMarkPrivateLoginReady
        },
        true,
        read
      )
      expect(note).toHaveBeenCalledWith('1.6.7')

      // Own agy still marks ready even on a fallback login-shell reading.
      note.mockClear()
      await checkAcpLaunchVersion(
        ANTIGRAVITY_LAUNCH_SPEC,
        {
          command: '/opt/own/agy',
          prefixArgs: [],
          cwd: root,
          env: fallbackEnv
        },
        true,
        read
      )
      expect(note).toHaveBeenCalledWith('1.6.7')
    })
  }
)
