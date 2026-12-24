import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runProcess } from '@orca/process-host'
import { expect, it } from 'vitest'
import { createHookListenerState } from '../../shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import {
  buildSpoolHookBody,
  readSpoolFile
} from '../../shared/agent-hook-listener/transport/agent-hook-spool'
import { buildAgentResumeStartupPlan } from '../../shared/agent-launch/startup/tui-agent-resume-startup'
import { sanitizeHydratedEntry } from '../agent-hooks/server/server-persistence-validation'
import { polytokenHookScript } from './polytoken-hook-script'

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
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }
)
