import { execSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { buildShellCommandFromArgv } from '../../shared/agent-launch/startup/tui-agent-startup-shell'
import { buildAiVaultLocalResumeStartup } from '../../shared/ai-vault/resume/ai-vault-resume-startup'
import {
  resolveVibeHistoryStores,
  resolveVibeHistoryResumeEnv
} from '../mistral-vibe/vibe-history-stores'
import { isolatedScanRoots } from '../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../ai-vault/session-scanner'
import { applyManagedDataAccountEnvironment } from './launch-environment'
import * as accounts from './service'

it.each(['default', 'custom'])(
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
        layout === 'custom' ? join(root, 'separate-history') : join(home, 'logs', 'session')
      if (layout === 'custom') {
        await writeFile(
          join(home, 'config.toml'),
          `[session_logging]\nsave_dir = ${JSON.stringify(saved)}`
        )
      }
      const sessionId = 'synthetic-conversation'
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

      const result = await scanAiVaultSessions({
        ...isolatedScanRoots(root),
        wslHomeDirs: [],
        mistralVibeSessionDirs: (await resolveVibeHistoryStores()).map((store) => store.rootDir)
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
      const env = await resolveVibeHistoryResumeEnv({ ...startup.env }, true)
      applyManagedDataAccountEnvironment(env, { launchAgent: session.agent })
      const output = execSync(startup.command, {
        cwd: startup.cwd,
        env,
        windowsHide: true,
        encoding: 'utf8'
      })
      expect(JSON.parse(output)).toEqual([home, '--resume', sessionId])
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  }
)
