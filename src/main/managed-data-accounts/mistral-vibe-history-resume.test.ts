import { execSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { buildAgentResumeStartupPlan } from '../../shared/agent-launch/startup/tui-agent-resume-startup'
import {
  tokenizeStartupCommand,
  buildShellCommandFromArgv
} from '../../shared/agent-launch/startup/tui-agent-startup-shell'
import { buildAiVaultLocalResumeStartup } from '../../shared/ai-vault/resume/ai-vault-resume-startup'
import {
  resolveVibeTerminalSession,
  resolveVibeHistoryStores,
  resolveVibeHistoryResumeEnv
} from '../mistral-vibe/vibe-history-stores'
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
        'console.log(JSON.stringify([process.env.VIBE_HOME, ...process.argv.slice(2)]))'
      )
      const startup = buildAiVaultLocalResumeStartup({
        session,
        host: { platform: process.platform, liveShell: undefined, codexHome: null },
        settings: null,
        commandOverride: buildShellCommandFromArgv(
          [process.execPath, 'probe.cjs'],
          process.platform === 'win32' ? 'cmd' : 'posix'
        ),
        embedCwd: false
      })
      const env = await resolveVibeHistoryResumeEnv({ ...startup.env }, true, startup.cwd)
      applyManagedDataAccountEnvironment(env, { launchAgent: session.agent })
      const output = execSync(startup.command, {
        cwd: startup.cwd,
        env,
        windowsHide: true,
        encoding: 'utf8'
      })
      expect(JSON.parse(output)).toEqual([home, '--resume', sessionId])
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
