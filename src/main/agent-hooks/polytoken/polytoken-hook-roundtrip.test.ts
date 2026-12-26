import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runProcess } from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import { polytokenProfileFiles } from './polytoken-profile-files'
import { polytokenHookService } from './hook-service'
import { getSharedManagedScriptPath } from '../installation/scripts/managed-hook-script-path'
import { createHookListenerState } from '#shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '#shared/agent-hook-listener/normalization/normalize-hook-payload'
import {
  buildSpoolHookBody,
  readSpoolFile
} from '#shared/agent-hook-listener/transport/agent-hook-spool'
import { buildAgentResumeStartupPlan } from '#shared/agent-launch/startup/tui-agent-resume-startup'
import { sanitizeHydratedEntry } from '../server/persistence/saved-status-validation'
import { polytokenHookScript } from './polytoken-hook-script'

it.skipIf(process.platform === 'win32')(
  'keeps both profile hooks active until removal without crossing roots',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'polytoken-profiles-'))
    try {
      vi.stubEnv('HOME', home)
      vi.stubEnv('SHELL', '/bin/sh')
      expect(getSharedManagedScriptPath('test')).toBe(join(home, '.orca', 'agent-hooks', 'test'))
      const install = async (directory: string) => {
        const result = await polytokenHookService.install({
          agentDefaultEnv: { polytoken: { POLYTOKEN_CONFIG_PATH: directory } }
        })
        expect(result.state).toBe('installed')
        const rules = JSON.parse(await readFile(result.configPath, 'utf8'))
        return rules.find((rule: { event: string }) => rule.event === 'stop').handler.bash
      }
      const a = join(home, 'first')
      const b = join(home, 'second profile')
      const first = await install(a)
      const copied = await readFile(join(a, 'hooks.json'), 'utf8')
      const config = join(b, 'hooks.json')
      await mkdir(b)
      await writeFile(config, copied)
      const conflict = await polytokenHookService.install({
        agentDefaultEnv: { polytoken: { POLYTOKEN_CONFIG_PATH: b } }
      })
      expect(conflict.state).toBe('error')
      expect(await readFile(config, 'utf8')).toBe(copied)
      const template = getSharedManagedScriptPath(polytokenProfileFiles(config).template)
      await writeFile(config, await readFile(template, 'utf8'))
      const second = await install(b)
      const spool = join(home, 'spool')
      await writeFile(join(home, 'endpoint'), '')
      const invoke = async (command: string, directory: string) => {
        await rm(spool, { recursive: true, force: true })
        const result = await runProcess({
          program: '/bin/sh',
          args: ['-c', command],
          input: '{"event":"stop"}',
          env: {
            HOME: home,
            PATH: '/bin:/usr/bin',
            POLYTOKEN_CONFIG_PATH: directory,
            ORCA_PANE_KEY: 'tab-1:11111111-1111-4111-8111-111111111111',
            ORCA_AGENT_HOOK_ENDPOINT: join(home, 'endpoint'),
            ORCA_AGENT_HOOK_ENV: 'test',
            ORCA_AGENT_HOOK_VERSION: '1',
            POLYTOKEN_SESSION_ID: '0a78mj-stock',
            POLYTOKEN_HOOK_EVENT: 'stop'
          },
          timeoutMs: 5000
        })
        expect(result.code).toBe(0)
        return (await readdir(spool).catch(() => [])).length
      }
      expect(await invoke(first, a)).toBe(1)
      expect(await invoke(second, b)).toBe(1)
      expect(await invoke(first, b)).toBe(0)
      await polytokenHookService.remove()
      expect(await invoke(first, a)).toBe(0)
      expect(await invoke(second, b)).toBe(0)
    } finally {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  }
)

it.runIf(process.platform !== 'win32')(
  'resumes a Polytoken pane from an idle hook spooled during host restart',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'polytoken-hook-'))
    const endpoint = join(home, 'endpoint')
    const paneKey = 'tab-1:11111111-1111-4111-8111-111111111111'
    try {
      await writeFile(endpoint, '')
      const result = await runProcess({
        program: '/bin/sh',
        args: ['-c', polytokenHookScript()],
        env: {
          PATH: '/usr/bin:/bin',
          HOME: home,
          ORCA_PANE_KEY: paneKey,
          ORCA_AGENT_HOOK_ENDPOINT: endpoint,
          ORCA_AGENT_HOOK_ENV: 'test',
          ORCA_AGENT_HOOK_VERSION: '1',
          POLYTOKEN_HOOK_EVENT: 'session_start',
          POLYTOKEN_SESSION_ID: '0a78mj-stock',
          POLYTOKEN_MODEL_NAME: 'demo(high)'
        },
        input: '{"event":"session_start","matcher_subject":"session_start"}',
        timeoutMs: 5000
      })
      expect(result).toMatchObject({ code: 0, stdout: '', stderr: '' })
      const spool = join(home, 'spool')
      const [file] = await readdir(spool)
      const [record] = readSpoolFile(join(spool, file)).records
      expect(record.source).toBe('polytoken')
      expect(record.payload).toMatchObject({ model_name: 'demo(high)' })
      const row = normalizeHookPayload(
        createHookListenerState(),
        'polytoken',
        buildSpoolHookBody(record),
        'test'
      )
      const restored = sanitizeHydratedEntry(paneKey, { ...row, receivedAt: 1, stateStartedAt: 1 })
      expect(restored?.providerSessionOnly).toBe(true)
      if (!restored?.providerSession) {
        throw new Error('Missing session identity')
      }
      expect(
        buildAgentResumeStartupPlan({
          agent: 'polytoken',
          providerSession: restored.providerSession,
          cmdOverrides: {},
          platform: 'linux'
        })?.launchCommand
      ).toBe("polytoken continue '0a78mj-stock'")
      const cancelledDir = join(home, 'cancelled-profile')
      let calls = 0
      const latched = await polytokenHookService.install(
        { agentDefaultEnv: { polytoken: { POLYTOKEN_CONFIG_PATH: cancelledDir } } },
        () => ++calls !== 2
      )
      expect(latched.state).toBe('skipped')
      await expect(readFile(join(cancelledDir, 'hooks.json'), 'utf8')).rejects.toThrow()
      await expect(
        readFile(
          getSharedManagedScriptPath(
            polytokenProfileFiles(join(cancelledDir, 'hooks.json')).script
          ),
          'utf8'
        )
      ).rejects.toThrow()
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }
)
