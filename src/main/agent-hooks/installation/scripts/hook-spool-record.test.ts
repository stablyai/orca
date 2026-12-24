import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'

import { buildPosixHookSpoolLines } from './hook-stdin-contract'
import { getManagedScript as getClaudeManagedScript } from '../../../claude/hooks/hook-script'
import { getManagedScript as getCopilotManagedScript } from '../../../copilot/copilot-managed-script'
import { readSpoolFile } from '../../../../shared/agent-hook-listener/transport/agent-hook-spool'

describe('POSIX hook spool record', () => {
  it.skipIf(process.platform === 'win32')(
    'writes one replayable line for line breaks, quotes and non-UTF-8 bytes in values and a multi-line payload',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'orca-spool-record-'))
      try {
        const endpoint = join(dir, 'endpoint.env')
        await writeFile(endpoint, '')
        const scriptPath = join(dir, 'hook.sh')
        await writeFile(
          scriptPath,
          [
            'payload=$(cat)',
            // Shell-set, so the value can hold a byte that is not UTF-8.
            `ORCA_TAB_ID=$(printf 't\\377"\\\\\\tx\\r')`,
            ...buildPosixHookSpoolLines('claude'),
            'spool_hook_event'
          ].join('\n')
        )
        const result = await runProcess({
          program: '/bin/sh',
          args: [scriptPath],
          env: {
            PATH: '/usr/bin:/bin',
            LC_ALL: 'en_US.UTF-8',
            ORCA_PANE_KEY: 'tab1:pa\nne\r',
            ORCA_WORKTREE_ID: 'w"\\x',
            ORCA_AGENT_HOOK_ENDPOINT: endpoint
          },
          input: '{\n  "hook_event_name": "Stop",\n  "msg": "a\\nb"\n}\n',
          timeoutMs: 5000
        })
        expect(result.code).toBe(0)
        const [file] = await readdir(join(dir, 'spool'))
        const { records } = readSpoolFile(join(dir, 'spool', file))
        expect(records).toHaveLength(1)
        expect(records[0]).toMatchObject({
          paneKey: 'tab1:pa ne ',
          tabId: 't�"\\ x ',
          worktreeId: 'w"\\x',
          source: 'claude',
          payload: { hook_event_name: 'Stop', msg: 'a\nb' }
        })
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'spools Claude tool events up to 4 MiB only when enabled, reserves 1 MiB for Stop, and skips other sources',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'orca-spool-claude-tools-'))
      try {
        const endpoint = join(dir, 'endpoint.env')
        await writeFile(endpoint, '')
        const runSpool = async (source: string, input: string, spoolToolEvents = false) => {
          const scriptPath = join(dir, `hook-${source}-${spoolToolEvents ? 'wsl' : 'default'}.sh`)
          await writeFile(
            scriptPath,
            [
              'payload=$(cat)',
              ...buildPosixHookSpoolLines(source, undefined, { spoolToolEvents }),
              'spool_hook_event'
            ].join('\n')
          )
          const result = await runProcess({
            program: '/bin/sh',
            args: [scriptPath],
            env: {
              PATH: '/usr/bin:/bin',
              ORCA_PANE_KEY: 'tab1:pane1',
              ORCA_AGENT_HOOK_ENDPOINT: endpoint
            },
            input,
            timeoutMs: 5000
          })
          expect(result.code).toBe(0)
        }

        const preToolUse =
          '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_use_id":"t1"}\n'
        await runSpool('codex', preToolUse, true)
        await runSpool('muse', '{"hook_event_name":"PreLLMCall","messages":[]}\n')
        await runSpool('claude', preToolUse, false)
        await runSpool('claude', preToolUse, true)

        const [file] = await readdir(join(dir, 'spool'))
        const spoolPath = join(dir, 'spool', file)
        expect(readSpoolFile(spoolPath).records.map((r) => [r.source, r.payload])).toEqual([
          ['claude', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1' }]
        ])

        // At 4 MiB, further Claude tool events are dropped while Stop still fits in the reserved 1 MiB.
        await writeFile(spoolPath, Buffer.alloc(4 * 1024 * 1024, 0x0a))
        await runSpool('claude', preToolUse, true)
        expect(readSpoolFile(spoolPath).records).toHaveLength(0)

        await runSpool('claude', '{"hook_event_name":"Stop"}\n', true)
        expect(readSpoolFile(spoolPath).records.map((r) => r.payload)).toEqual([
          { hook_event_name: 'Stop' }
        ])
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'local Claude hook script skips tool events while WSL Claude hook script spools them',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'orca-spool-local-claude-'))
      try {
        const endpoint = join(dir, 'endpoint.env')
        await writeFile(endpoint, '')
        const localScriptPath = join(dir, 'claude-local.sh')
        await writeFile(
          localScriptPath,
          getClaudeManagedScript('local', { source: 'claude', decidesPreToolUse: true })
        )
        const env = {
          PATH: '/usr/bin:/bin',
          ORCA_PANE_KEY: 'tab1:local',
          ORCA_AGENT_HOOK_ENDPOINT: endpoint
        }
        for (const eventName of [
          'PreToolUse',
          'PostToolUse',
          'PostToolUseFailure',
          'PostToolBatch'
        ]) {
          const result = await runProcess({
            program: '/bin/sh',
            args: [localScriptPath],
            env,
            input: `{"hook_event_name":"${eventName}","tool_name":"Bash","tool_use_id":"t1"}\n`,
            timeoutMs: 5000
          })
          expect(result.code).toBe(0)
        }
        const stopResult = await runProcess({
          program: '/bin/sh',
          args: [localScriptPath],
          env,
          input: '{"hook_event_name":"Stop"}\n',
          timeoutMs: 5000
        })
        expect(stopResult.code).toBe(0)

        const [file] = await readdir(join(dir, 'spool'))
        const spoolPath = join(dir, 'spool', file)
        expect(readSpoolFile(spoolPath).records.map((r) => r.payload)).toEqual([
          { hook_event_name: 'Stop' }
        ])

        const wslScriptPath = join(dir, 'claude-wsl.sh')
        await writeFile(
          wslScriptPath,
          getClaudeManagedScript('posix', {
            source: 'claude',
            decidesPreToolUse: true,
            spoolToolEvents: true
          })
        )
        const wslResult = await runProcess({
          program: '/bin/sh',
          args: [wslScriptPath],
          env,
          input: '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_use_id":"t2"}\n',
          timeoutMs: 5000
        })
        expect(wslResult.code).toBe(0)
        expect(readSpoolFile(spoolPath).records.map((r) => r.payload)).toEqual([
          { hook_event_name: 'Stop' },
          { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't2' }
        ])
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'names Copilot events whose payload does not, and skips its tool events',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'orca-spool-event-'))
      try {
        const endpoint = join(dir, 'endpoint.env')
        await writeFile(endpoint, '')
        const scriptPath = join(dir, 'hook.sh')
        await writeFile(scriptPath, getCopilotManagedScript('posix'))
        const run = (event: string) =>
          runProcess({
            program: '/bin/sh',
            args: [scriptPath],
            env: {
              PATH: '/usr/bin:/bin',
              ORCA_PANE_KEY: 'tab1:pane',
              ORCA_WORKTREE_ID: 'w',
              ORCA_AGENT_HOOK_ENDPOINT: endpoint,
              ORCA_COPILOT_HOOK_EVENT: event
            },
            input: '{"sessionId":"s"}\n',
            timeoutMs: 5000
          })
        await run('PreToolUse')
        await run('SessionEnd')
        const [file] = await readdir(join(dir, 'spool'))
        const { records } = readSpoolFile(join(dir, 'spool', file))
        expect(records).toHaveLength(1)
        expect(records[0]).toMatchObject({ source: 'copilot', hookEventName: 'SessionEnd' })
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  )
})
