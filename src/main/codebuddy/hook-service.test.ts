import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { describe, expect, it } from 'vitest'

import { getManagedScript } from '../claude/hooks/hook-script'

async function runCodeBuddyManagedHook(extraEnv: NodeJS.ProcessEnv) {
  const dir = await mkdtemp(join(tmpdir(), 'orca-codebuddy-hook-'))
  try {
    const endpoint = join(dir, 'endpoint.env')
    const script = join(dir, 'codebuddy-hook.sh')
    await writeFile(endpoint, 'ORCA_AGENT_HOOK_PORT=9\nORCA_AGENT_HOOK_TOKEN=stale\n')
    await writeFile(script, getManagedScript('posix', { source: 'codebuddy' }))

    const inheritedEnv: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (
        value !== undefined &&
        !key.startsWith('ORCA_') &&
        !key.startsWith('CODEBUDDY_') &&
        !['CLAUDE_JOB_DIR', 'GROK_HOOK_EVENT', 'DEVIN_PROJECT_DIR'].includes(key)
      ) {
        inheritedEnv[key] = value
      }
    }
    const result = await runProcess({
      program: '/bin/sh',
      args: [script],
      env: { ...inheritedEnv, ORCA_AGENT_HOOK_ENDPOINT: endpoint, ...extraEnv },
      input: '{"hook_event_name":"SessionStart"}\n',
      timeoutMs: 5000
    })

    return { result, files: (await readdir(dir)).sort() }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('CodeBuddy managed hook background guard', () => {
  it('skips both background markers without a spool and keeps interactive delivery', async () => {
    const backgroundCases = [
      { CODEBUDDY_SESSION_KIND: 'bg' },
      { CODEBUDDY_JOB_DIR: '/tmp/codebuddy-job' }
    ]

    for (const marker of backgroundCases) {
      const { result, files } = await runCodeBuddyManagedHook({
        ORCA_PANE_KEY: 'tab:0',
        ...marker
      })
      expect(result.code).toBe(0)
      expect(result.stdout).toBe('{}\n')
      expect(result.stderr).toBe('')
      expect(files).toEqual(['codebuddy-hook.sh', 'endpoint.env'])
    }

    const { result, files } = await runCodeBuddyManagedHook({
      ORCA_PANE_KEY: 'tab:0',
      CODEBUDDY_SESSION_KIND: 'interactive'
    })
    expect(result.code).toBe(0)
    expect(result.stdout).toBe('{}\n')
    expect(result.stderr).toBe('')
    expect(files).toEqual(['codebuddy-hook.sh', 'endpoint.env', 'spool'])
  })
})
