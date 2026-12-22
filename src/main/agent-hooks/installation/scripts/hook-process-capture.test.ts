import { chmod, mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'

import { buildHookProcessCapture, HOOK_PARENT_CAPTURE } from './hook-process-capture'
import { buildPosixHookMetadataCacheLines } from './hook-post-command'
import { buildPosixClaudeDecisionModeLines } from '../../../claude/hooks/claude-hook-decision-script'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { readAgentProcessIdentity } from '../../../../shared/agent-status/process/agent-process-presence'
import { probeAgentProcessPresence } from '../../../../shared/agent-status/process/agent-process-presence-probe'
import {
  readHostHookAgentProcess,
  primeHostLinuxPidNamespace,
  readHostLinuxPidNamespace
} from '../../../../shared/agent-status/process/linux-pid-namespace'

describe('Claude hook process capture cache', () => {
  it.skipIf(process.platform !== 'darwin')(
    'reuses the pane cache on tool events for the same agent and launch, and asks ps again on any other event',
    async () => {
      const home = await mkdtemp(join(tmpdir(), 'orca-presence-cache-'))
      try {
        const scriptPath = join(home, 'claude-hook.sh')
        await writeFile(
          scriptPath,
          [
            '#!/bin/sh',
            'payload=$(cat)',
            ...buildPosixClaudeDecisionModeLines(),
            ...buildPosixHookMetadataCacheLines(),
            ...buildHookProcessCapture({ reuseOnToolEvents: true }),
            'printf "%s" "$orca_agent_process"',
            'printf "%s" "${LC_ALL-unset}" >&2'
          ].join('\n'),
          { mode: 0o700 }
        )
        const endpoint = join(home, 'endpoint.env')
        await writeFile(endpoint, '')
        await mkdir(join(home, 'hook-metadata'))
        const cacheFile = join(home, 'hook-metadata', 'pane-presence-test-pane')
        const seed = (token: string): Promise<void> =>
          writeFile(
            cacheFile,
            `header\n${process.pid} ${token.length}:${token} {"pid":${process.pid},"platform":"darwin","startTime":"cached"}\n`
          )
        let lcAllAfter = ''
        const run = async (payload: string, lcAll?: string): Promise<string | undefined> => {
          const result = await runProcess({
            program: '/bin/sh',
            args: ['-c', `${HOOK_PARENT_CAPTURE}/bin/sh ${quotePosixShell(scriptPath)}`],
            env: {
              HOME: home,
              PATH: '/usr/bin:/bin',
              ORCA_PANE_KEY: 'presence-test-pane',
              ORCA_AGENT_LAUNCH_TOKEN: 'launch-1',
              ORCA_AGENT_HOOK_ENDPOINT: endpoint,
              ...(lcAll === undefined ? {} : { LC_ALL: lcAll })
            },
            input: payload,
            timeoutMs: 5000
          })
          lcAllAfter = result.stderr
          // The decision lines answer `{}` first, as Claude Code requires.
          return readAgentProcessIdentity(result.stdout.split('\n').pop())?.startTime
        }

        const toolEvent = '{"hook_event_name": "PostToolUse", "tool_name": "Bash"}'
        await seed('launch-1')
        expect(await run(toolEvent)).toBe('cached')
        expect(lcAllAfter).toBe('unset')
        expect(await run(toolEvent, 'en_US.UTF-8')).toBe('cached')
        expect(lcAllAfter).toBe('en_US.UTF-8')
        const fresh = await run('{"hook_event_name":"SessionStart","agent_type":"tool_name"}')
        expect(fresh).not.toBe('cached')
        expect(
          await probeAgentProcessPresence({
            pid: process.pid,
            platform: 'darwin',
            startTime: fresh!
          })
        ).toBe('live')
        expect(await run(toolEvent)).toBe(fresh)
        // The pane's packed-header line survives the rewrite.
        expect((await readFile(cacheFile, 'utf8')).split('\n')[0]).toBe('header')

        await seed('launch-1')
        expect(
          await run('{"hook_event_name":"UserPromptSubmit","prompt":"say \\"tool_name\\": now"}')
        ).toBe(fresh)
        expect(await run(toolEvent)).toBe(fresh)

        await seed('launch-0')
        expect(await run(toolEvent)).toBe(fresh)

        // A refresh that cannot replace the record must not leave the old one reusable, or end the hook.
        const prompt = '{"hook_event_name":"UserPromptSubmit","prompt":"hi"}'
        await seed('launch-1')
        await chmod(join(home, 'hook-metadata'), 0o500)
        expect(await run(prompt)).toBe(fresh)
        expect(await run(toolEvent)).toBe(fresh)
        await seed('launch-1')
        await chmod(cacheFile, 0o400)
        expect(await run(prompt)).toBe(fresh)
        await chmod(cacheFile, 0o600)
        await chmod(join(home, 'hook-metadata'), 0o700)

        // Another live agent sharing the pane keeps its record instead of trading it on every event.
        const other = `${process.ppid} 8:launch-1 {"pid":${process.ppid},"platform":"darwin","startTime":"other"}`
        await writeFile(cacheFile, `header\n${other}\n`)
        expect(await run(prompt)).toBe(fresh)
        expect((await readFile(cacheFile, 'utf8')).split('\n')[1]).toBe(other)

        // Only the header cache creates the file unless createCacheFile is opted in.
        await rm(cacheFile)
        expect(await run(prompt)).toBe(fresh)
        await expect(readFile(cacheFile)).rejects.toThrow()

        const createScriptPath = join(home, 'antigravity-hook.sh')
        await writeFile(
          createScriptPath,
          [
            '#!/bin/sh',
            'orca_hook_tool_event=',
            'case "${ORCA_ANTIGRAVITY_EVENT:-}" in PreToolUse|PostToolUse) orca_hook_tool_event=1 ;; esac',
            ...buildPosixHookMetadataCacheLines(),
            ...buildHookProcessCapture({ reuseOnToolEvents: true, createCacheFile: true }),
            'printf "%s" "$orca_agent_process"'
          ].join('\n'),
          { mode: 0o700 }
        )
        const runAgy = async (eventName: string): Promise<string | undefined> => {
          const result = await runProcess({
            program: '/bin/sh',
            args: ['-c', `${HOOK_PARENT_CAPTURE}/bin/sh ${quotePosixShell(createScriptPath)}`],
            env: {
              HOME: home,
              PATH: '/usr/bin:/bin',
              ORCA_ANTIGRAVITY_EVENT: eventName,
              ORCA_PANE_KEY: 'presence-test-pane',
              ORCA_AGENT_LAUNCH_TOKEN: 'launch-1',
              ORCA_AGENT_HOOK_ENDPOINT: endpoint
            },
            timeoutMs: 5000
          })
          return readAgentProcessIdentity(result.stdout)?.startTime
        }
        expect(await runAgy('PreInvocation')).toBe(fresh)
        const agyCreated = (await readFile(cacheFile, 'utf8')).split('\n')
        expect(agyCreated[0]).toBe('')
        expect(agyCreated[1]).toContain(`"startTime":"${fresh}"`)
        await writeFile(
          cacheFile,
          `\n${process.pid} 8:launch-1 {"pid":${process.pid},"platform":"darwin","startTime":"cached"}\n`
        )
        expect(await runAgy('PreToolUse')).toBe('cached')
        await seed('launch-1')
        expect(await runAgy('PreInvocation')).toBe(fresh)
        expect((await readFile(cacheFile, 'utf8')).split('\n')[0]).toBe('header')

        // A ps that finds nothing (the recorded process is gone) empties the record instead of keeping it reusable.
        const deadPid = 2 ** 22 + 1
        await writeFile(
          cacheFile,
          `header\n${deadPid} 8:launch-1 {"pid":${deadPid},"platform":"darwin","startTime":"cached"}\n`
        )
        const direct = (payload: string) =>
          runProcess({
            program: '/bin/sh',
            args: [scriptPath],
            env: {
              HOME: home,
              PATH: '/usr/bin:/bin',
              ORCA_PANE_KEY: 'presence-test-pane',
              ORCA_AGENT_LAUNCH_TOKEN: 'launch-1',
              ORCA_AGENT_HOOK_ENDPOINT: endpoint,
              ORCA_HOOK_AGENT_PID: String(deadPid)
            },
            input: payload,
            timeoutMs: 5000
          })
        await direct(prompt)
        expect(await readFile(cacheFile, 'utf8')).toBe('header\n')
        expect((await direct(toolEvent)).stdout).toBe('{}\n')
      } finally {
        await rm(home, { recursive: true, force: true })
      }
    }
  )
})

describe('Linux hook process capture PID namespace', () => {
  it.skipIf(process.platform !== 'linux')(
    'captures the host PID namespace so same-namespace hooks probe as live',
    async () => {
      const home = await mkdtemp(join(tmpdir(), 'orca-linux-ns-'))
      try {
        const scriptPath = join(home, 'hook.sh')
        await writeFile(
          scriptPath,
          ['#!/bin/sh', ...buildHookProcessCapture(), 'printf "%s" "$orca_agent_process"'].join(
            '\n'
          ),
          { mode: 0o700 }
        )
        const result = await runProcess({
          program: '/bin/sh',
          args: ['-c', `${HOOK_PARENT_CAPTURE}/bin/sh ${quotePosixShell(scriptPath)}`],
          env: {
            HOME: home,
            PATH: '/usr/bin:/bin',
            ORCA_PANE_KEY: 'linux-ns-test-pane'
          },
          timeoutMs: 5000
        })
        await primeHostLinuxPidNamespace()
        const hostNs = readHostLinuxPidNamespace()
        expect(hostNs).toMatch(/^pid:\[\d+\]$/)
        const identity = readAgentProcessIdentity(result.stdout)
        expect(identity).toMatchObject({
          pid: process.pid,
          platform: 'linux',
          pidNamespace: hostNs
        })
        expect(readHostHookAgentProcess('claude', result.stdout)).toEqual(identity)
        expect(await probeAgentProcessPresence(identity)).toBe('live')
      } finally {
        await rm(home, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'marks a hook captured inside bwrap --unshare-pid as foreign so host probing does not treat it as exited',
    async (ctx) => {
      const bwrapCheck = await runProcess({
        program: 'bwrap',
        args: [
          '--ro-bind',
          '/',
          '/',
          '--dev',
          '/dev',
          '--proc',
          '/proc',
          '--unshare-pid',
          '/bin/true'
        ],
        timeoutMs: 5000
      }).catch(() => null)
      if (!bwrapCheck || bwrapCheck.code !== 0) {
        ctx.skip()
      }

      const home = await mkdtemp(join(tmpdir(), 'orca-bwrap-ns-'))
      try {
        const scriptPath = join(home, 'hook.sh')
        await writeFile(
          scriptPath,
          ['#!/bin/sh', ...buildHookProcessCapture(), 'printf "%s" "$orca_agent_process"'].join(
            '\n'
          ),
          { mode: 0o700 }
        )
        // Inside bwrap --unshare-pid, bwrap init is PID 1, the outer /bin/sh (simulating Claude) is PID 2,
        // and the inner hook command captures PPID=2 alongside the isolated PID namespace.
        const result = await runProcess({
          program: 'bwrap',
          args: [
            '--ro-bind',
            '/',
            '/',
            '--dev',
            '/dev',
            '--proc',
            '/proc',
            '--unshare-pid',
            '/bin/sh',
            '-c',
            `/bin/sh -c ${quotePosixShell(`${HOOK_PARENT_CAPTURE}/bin/sh ${quotePosixShell(scriptPath)}`)}`
          ],
          env: {
            HOME: home,
            PATH: '/usr/bin:/bin',
            ORCA_PANE_KEY: 'bwrap-ns-test-pane'
          },
          timeoutMs: 5000
        })
        await primeHostLinuxPidNamespace()
        const hostNs = readHostLinuxPidNamespace()
        const identity = readAgentProcessIdentity(result.stdout)
        expect(identity).toBeDefined()
        expect(identity?.pid).toBe(2)
        expect(identity?.platform).toBe('linux')
        expect(identity?.pidNamespace).toMatch(/^pid:\[\d+\]$/)
        expect(identity?.pidNamespace).not.toBe(hostNs)
        expect(readHostHookAgentProcess('claude', result.stdout)).toBeUndefined()
        expect(await probeAgentProcessPresence(identity)).toBe('unverifiable')
      } finally {
        await rm(home, { recursive: true, force: true })
      }
    }
  )
})
