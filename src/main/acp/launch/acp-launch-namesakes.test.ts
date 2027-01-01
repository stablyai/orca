import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/acp/antigravity-acp-launch-spec'
import { DSH_LAUNCH_SPEC } from '../../dsh/dsh-acp-launch-spec'
import { chooseManagedAgentCli } from '../../managed-agent-cli/managed-agent-cli-choice'
import {
  onManagedAgentUse,
  rememberManagedAgentRelease
} from '../../managed-agent-cli/managed-agent-cli-registry'
import { acpHostBackendInput, resolveAcpLaunchCommand } from './acp-launch-command'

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
  'Antigravity own copy choice, sign-in and mark rules',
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
    })

    afterAll(() => rm(root, { recursive: true, force: true }))

    it('follows the choice table, below-1.5.30 fallback, mark rule and background download signal', async () => {
      const own = '/opt/own/agy'
      const events: { agent: string; installIfMissing?: boolean }[] = []
      onManagedAgentUse((agent, options) => events.push({ agent, ...options }))

      // No agy at all -> null (shows Install card).
      expect(
        await chooseManagedAgentCli({
          agent: 'antigravity',
          ownCommand: null,
          minimumVersion: '1.6.5',
          stayOwnBelowVersion: '1.5.30',
          readVersion: async () => null,
          dataDirectory: root
        })
      ).toMatchObject({ command: null, source: null, mayMarkPrivateLoginReady: false })

      // Mac own 1.6.0 (too old, >= 1.5.30) without Orca copy: stays on own, chat start requests copy.
      expect(
        await chooseManagedAgentCli({
          agent: 'antigravity',
          ownCommand: own,
          minimumVersion: '1.6.5',
          stayOwnBelowVersion: '1.5.30',
          readVersion: async () => '1.6.0',
          dataDirectory: root,
          wantManagedCopy: true
        })
      ).toMatchObject({
        command: own,
        source: 'own',
        olderOwnPresent: true,
        mayMarkPrivateLoginReady: false,
        wantsManagedCopy: true
      })
      expect(events).toEqual([{ agent: 'antigravity', installIfMissing: true }])
      events.length = 0

      // Install Orca's copy.
      rememberManagedAgentRelease('antigravity', managedFolder)

      // Own new enough (1.6.5) or unreadable -> own wins.
      expect(
        await chooseManagedAgentCli({
          agent: 'antigravity',
          ownCommand: own,
          minimumVersion: '1.6.5',
          stayOwnBelowVersion: '1.5.30',
          readVersion: async () => '1.6.5',
          dataDirectory: root
        })
      ).toMatchObject({ command: own, source: 'own', mayMarkPrivateLoginReady: true })

      expect(
        await chooseManagedAgentCli({
          agent: 'antigravity',
          ownCommand: own,
          minimumVersion: '1.6.5',
          stayOwnBelowVersion: '1.5.30',
          readVersion: async () => null,
          dataDirectory: root
        })
      ).toMatchObject({ command: own, source: 'own', mayMarkPrivateLoginReady: false })

      // Mac own 1.6.0 with Orca copy -> Orca's copy runs, never marks private logins ready.
      expect(
        await chooseManagedAgentCli({
          agent: 'antigravity',
          ownCommand: own,
          minimumVersion: '1.6.5',
          stayOwnBelowVersion: '1.5.30',
          readVersion: async () => '1.6.0',
          dataDirectory: root,
          countUse: true
        })
      ).toMatchObject({
        command: managedBin,
        source: 'managed',
        ownCommand: own,
        ownVersion: '1.6.0',
        olderOwnPresent: true,
        mayMarkPrivateLoginReady: false
      })
      expect(events).toEqual([{ agent: 'antigravity' }])

      // Own below 1.5.30 (1.5.20 and 1.5.4) stays on own agy even when Orca's copy is present.
      for (const oldVersion of ['1.5.20', '1.5.4']) {
        expect(
          await chooseManagedAgentCli({
            agent: 'antigravity',
            ownCommand: own,
            minimumVersion: '1.6.5',
            stayOwnBelowVersion: '1.5.30',
            readVersion: async () => oldVersion,
            dataDirectory: root
          })
        ).toMatchObject({
          command: own,
          source: 'own',
          olderOwnPresent: true,
          mayMarkPrivateLoginReady: false,
          wantsManagedCopy: false
        })
      }

      // No own agy (or PATH pointing at Orca's own folder): Orca's copy runs; mark requires captured shell.
      expect(
        await chooseManagedAgentCli({
          agent: 'antigravity',
          ownCommand: managedBin,
          minimumVersion: '1.6.5',
          stayOwnBelowVersion: '1.5.30',
          readVersion: async () => '1.6.7',
          dataDirectory: root,
          loginShellCaptured: false
        })
      ).toMatchObject({
        command: managedBin,
        source: 'managed',
        ownCommand: null,
        mayMarkPrivateLoginReady: false
      })

      expect(
        await chooseManagedAgentCli({
          agent: 'antigravity',
          ownCommand: null,
          minimumVersion: '1.6.5',
          stayOwnBelowVersion: '1.5.30',
          readVersion: async () => null,
          dataDirectory: root,
          loginShellCaptured: true
        })
      ).toMatchObject({
        command: managedBin,
        source: 'managed',
        mayMarkPrivateLoginReady: true
      })
    })

    it('keeps explicit Command setting and routes shared sign-in to older own agy (>= 1.5.5)', async () => {
      rememberManagedAgentRelease('antigravity', managedFolder)
      const binDir = await mkdtemp(join(root, 'own-bin-'))
      const customBin = join(binDir, 'custom-agy')
      const oldOwnBin = join(binDir, 'agy')
      await writeFile(customBin, '#!/bin/sh\necho "1.6.0"\n', { mode: 0o755 })
      await writeFile(oldOwnBin, '#!/bin/sh\necho "1.6.0"\n', { mode: 0o755 })

      // Explicit Command setting always wins over Orca's copy.
      const resolved = await resolveAcpLaunchCommand(
        ANTIGRAVITY_LAUNCH_SPEC,
        { PATH: binDir, HOME: root },
        {
          commandSettings: { agentCmdOverrides: { antigravity: customBin } },
          dataDirectory: root
        }
      )
      expect(resolved.command).toBe(customBin)

      // On macOS (minimum 1.6.5), own 1.6.0 loses to Orca's copy for chats/status, but owns shared sign-in.
      const platform = Object.getOwnPropertyDescriptor(process, 'platform')
      vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      try {
        const forStatus = await acpHostBackendInput(
          ANTIGRAVITY_LAUNCH_SPEC,
          { PATH: binDir, HOME: root },
          root,
          {}
        )
        const forSignIn = await acpHostBackendInput(
          ANTIGRAVITY_LAUNCH_SPEC,
          { PATH: binDir, HOME: root },
          root,
          {},
          { preferOlderOwn: true }
        )
        expect(forStatus?.command).toBe(managedBin)
        expect(forSignIn?.command).toBe(oldOwnBin)
      } finally {
        vi.restoreAllMocks()
        if (platform) {
          Object.defineProperty(process, 'platform', platform)
        }
      }
    })
  }
)
