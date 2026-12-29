import { buildVibeHistoryCopyCommand } from '#shared/ai-vault/resume/vibe-history-copy-command'
import { prepareAiVaultSessionResume } from '../ipc/ai-vault/ai-vault-resume'
import { execSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { buildAgentResumeStartupPlan } from '#shared/agent-launch/startup/tui-agent-resume-startup'
import {
  tokenizeStartupCommand,
  buildShellCommandFromArgv
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { buildAiVaultLocalResumeStartup } from '#shared/ai-vault/resume/ai-vault-resume-startup'
import {
  resolveVibeTerminalSession,
  resolveVibeHistoryStores,
  resolveVibeHistoryResumeEnv
} from '../native-chat/transcript-history/mistral-vibe/vibe-history-stores'
import { isolatedScanRoots } from '../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../ai-vault/session-scanner'
import { applyManagedDataAccountEnvironment } from './launch-environment'
import * as accounts from './service'

it.each(['default', 'absolute', 'relative'])(
  'resumes a %s History store in its owning Vibe account after switching accounts',
  async (layout) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-vibe-history-resume-'))
    try {
      vi.stubEnv('VIBE_HOME', join(root, 'system'))
      vi.stubEnv('MISTRAL_API_KEY', 'synthetic-system-key')
      const service = new accounts.ManagedDataAccountService(join(root, 'managed-data-accounts'))
      vi.spyOn(accounts, 'getManagedDataAccountService').mockReturnValue(service)
      await writeFile(join(root, 'auth_mechanism.json'), '{"version":1,"mechanism":"api_key"}')
      await writeFile(join(root, '.env'), 'MISTRAL_API_KEY="synthetic-key"')
      await service.add('mistral-vibe', root, 'A')
      const home = service.launchEnvironment('mistral-vibe').VIBE_HOME
      const saved =
        layout === 'default' ? join(home, 'logs', 'session') : join(root, 'separate-history')
      if (layout !== 'default') {
        await writeFile(
          join(home, 'config.toml'),
          `[session_logging]\nsave_dir = ${JSON.stringify(layout === 'relative' ? 'separate-history' : saved)}`
        )
      }
      const sessionId = 'a4e3289a-785a-4488-b238-f404d687c1b6'
      const dir = join(saved, 'unified', sessionId)
      const generation = '0000000000000001'
      await mkdir(join(dir, 'generations', generation), { recursive: true })
      await writeFile(
        join(dir, 'CURRENT'),
        JSON.stringify({
          store_format: 'mistral.vibe.unified-session-store/v1',
          session_id: sessionId,
          generation
        })
      )
      await writeFile(
        join(dir, 'generations', generation, 'projection-state.json'),
        JSON.stringify({
          session_id: sessionId,
          snapshot: { session: { id: sessionId } },
          session_api: { agent_config: { workdir: root }, turn_outcomes: { first: true } }
        })
      )
      await service.add('mistral-vibe', root, 'B')
      expect(service.launchEnvironment('mistral-vibe').VIBE_HOME).not.toBe(home)

      const providerSession = {
        key: 'session_id' as const,
        id: sessionId,
        cwd: root,
        transcriptPath: join(dir, 'CURRENT')
      }
      // The captured terminal route is currently available only for Unix-style locators on macOS.
      if (process.platform === 'darwin') {
        const resume = {
          agent: 'mistral-vibe' as const,
          platform: process.platform,
          cmdOverrides: {},
          launchCwd: root,
          providerSession
        }
        const identified = await resolveVibeTerminalSession(
          { key: 'session_id', id: sessionId },
          root
        )
        expect(identified).toEqual({
          ...providerSession,
          transcriptPath: await realpath(providerSession.transcriptPath)
        })
        const terminal = buildAgentResumeStartupPlan({ ...resume, providerSession: identified })
        expect.assert(terminal)
        expect(tokenizeStartupCommand(terminal.launchCommand, 'posix')).toMatchObject({
          tokens: ['vibe', '--workdir', root, '--resume', sessionId]
        })
        const resolved = await resolveVibeHistoryResumeEnv({ ...terminal.env }, true, root)
        applyManagedDataAccountEnvironment(resolved, { launchAgent: 'mistral-vibe' })
        expect(resolved.VIBE_HOME).toBe(home)
        expect(buildAgentResumeStartupPlan({ ...resume, isRemote: true })).toBeNull()
        expect(
          buildAgentResumeStartupPlan({ ...resume, agentCommand: 'VIBE_HOME=/other vibe' })
        ).toBeNull()
      }
      const result = await scanAiVaultSessions({
        ...isolatedScanRoots(root),
        wslHomeDirs: [],
        mistralVibeSessionDirs: (await resolveVibeHistoryStores([root])).map(
          (store) => store.rootDir
        )
      })
      const session = result.sessions.find((row) => row.sessionId === sessionId)
      expect.assert(session)
      await writeFile(
        join(root, 'probe.cjs'),
        'console.log(JSON.stringify([process.env.VIBE_HOME, process.env.MISTRAL_API_KEY === "", process.env.RESUME_PREF, ...process.argv.slice(2)]))'
      )
      const startup = buildAiVaultLocalResumeStartup({
        session,
        host: { platform: process.platform, liveShell: undefined, codexHome: null },
        settings: {
          agentDefaultArgs: { 'mistral-vibe': '--model fixture-model' },
          agentDefaultEnv: {
            'mistral-vibe': { RESUME_PREF: 'fixture-pref', MISTRAL_API_KEY: 'synthetic-pref-key' }
          }
        },
        commandOverride: buildShellCommandFromArgv(
          [process.execPath, 'probe.cjs'],
          process.platform === 'win32' ? 'cmd' : 'posix'
        ),
        embedCwd: false
      })
      const env = await resolveVibeHistoryResumeEnv({ ...startup.env }, true, startup.cwd)
      expect(session.agent).toBe('mistral-vibe')
      applyManagedDataAccountEnvironment(env, { launchAgent: 'mistral-vibe' })
      const output = execSync(startup.command, {
        cwd: startup.cwd,
        env,
        windowsHide: true,
        encoding: 'utf8'
      })
      expect(JSON.parse(output)).toEqual([
        home,
        true,
        'fixture-pref',
        '--model',
        'fixture-model',
        '--resume',
        sessionId
      ])
      const prepared = await prepareAiVaultSessionResume(
        {
          agent: session.agent,
          executionHostId: session.executionHostId,
          filePath: session.filePath,
          sessionId,
          codexHome: null,
          vibeCopyCwd: session.cwd
        },
        {}
      )
      expect(prepared).toEqual({
        useRealCodexHome: false,
        vibeCopyAccount: { home, managed: true }
      })
      const { vibeCopyAccount } = prepared
      expect.assert(vibeCopyAccount)
      const shell = process.platform === 'win32' ? 'cmd' : 'posix'
      const command = buildVibeHistoryCopyCommand(session, vibeCopyAccount, shell)
      for (const secret of ['synthetic-system-key', 'synthetic-key', 'synthetic-pref-key']) {
        expect(command).not.toContain(secret)
      }
      if (process.platform !== 'win32') {
        await writeFile(join(root, 'vibe'), '#!/bin/sh\nexec "$NODE_BIN" probe.cjs "$@"\n', {
          mode: 0o700
        })
        const copied = execSync(command, {
          cwd: tmpdir(),
          env: {
            PATH: `${root}:/usr/bin:/bin`,
            NODE_BIN: process.execPath,
            MISTRAL_API_KEY: 'synthetic-system-key'
          },
          encoding: 'utf8'
        })
        expect(JSON.parse(copied)).toEqual([home, true, null, '--resume', sessionId])
      }
      if (process.platform === 'darwin') {
        const other = service.launchEnvironment('mistral-vibe').VIBE_HOME
        const copy = join(other, 'logs', 'session', 'unified', sessionId)
        await mkdir(copy, { recursive: true })
        await cp(dir, copy, { recursive: true })
        await expect(
          resolveVibeTerminalSession({ key: 'session_id', id: sessionId }, root)
        ).rejects.toThrow('account owning')
        expect((await resolveVibeTerminalSession(providerSession, root)).transcriptPath).toBe(
          await realpath(providerSession.transcriptPath)
        )
      }
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  }
)

it.runIf(process.platform === 'darwin')(
  'counts one owner per account store, however it is spelled, and never skips an unparsable config',
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-vibe-owner-')))
    try {
      const system = join(root, 'system')
      vi.stubEnv('VIBE_HOME', system)
      const service = new accounts.ManagedDataAccountService(join(root, 'managed-data-accounts'))
      vi.spyOn(accounts, 'getManagedDataAccountService').mockReturnValue(service)
      const sessionId = 'a4e3289a-785a-4488-b238-f404d687c1b6'
      const writeStore = async (unified: string) => {
        const dir = join(unified, sessionId)
        await mkdir(join(dir, 'generations', '0000000000000001'), { recursive: true })
        await writeFile(
          join(dir, 'CURRENT'),
          JSON.stringify({
            store_format: 'mistral.vibe.unified-session-store/v1',
            session_id: sessionId,
            generation: '0000000000000001'
          })
        )
        await writeFile(
          join(dir, 'generations', '0000000000000001', 'projection-state.json'),
          JSON.stringify({
            session_id: sessionId,
            snapshot: { session: { id: sessionId } },
            session_api: { agent_config: { workdir: root }, turn_outcomes: { first: true } }
          })
        )
        return join(dir, 'CURRENT')
      }
      await mkdir(system)
      await writeFile(join(system, 'config.toml'), '[session_logging]\nsave_dir = "logs"\n')
      const current = await writeStore(join(system, 'logs', 'unified'))
      // The launch folder is the home through a link: both spellings name one store.
      await symlink(system, join(root, 'alias'))
      const bare = { key: 'session_id' as const, id: sessionId }
      expect((await resolveVibeTerminalSession(bare, join(root, 'alias'))).transcriptPath).toBe(
        current
      )
      expect(
        (
          await resolveVibeHistoryResumeEnv(
            { ORCA_VIBE_RESUME_FILE: current },
            true,
            join(root, 'alias')
          )
        ).VIBE_HOME
      ).toBe(system)

      await writeFile(join(root, 'auth_mechanism.json'), '{"version":1,"mechanism":"api_key"}')
      await writeFile(join(root, '.env'), 'MISTRAL_API_KEY="synthetic-key"')
      await service.add('mistral-vibe', root, 'A')
      const managed = service.launchEnvironment('mistral-vibe').VIBE_HOME
      const custom = join(root, 'custom')
      await writeStore(join(custom, 'unified'))
      // A config Vibe cannot parse still names a store that may hold the same ID.
      await writeFile(
        join(managed, 'config.toml'),
        `[session_logging]\nsave_dir = ${JSON.stringify(custom)}\nbroken =\n`
      )
      await expect(resolveVibeTerminalSession(bare, root)).rejects.toThrow('Could not read')
      await writeFile(
        join(managed, 'config.toml'),
        `[session_logging]\nsave_dir = ${JSON.stringify(custom)}\n`
      )
      await expect(resolveVibeTerminalSession(bare, root)).rejects.toThrow('account owning')
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  }
)
