import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProcessTableRow } from '../../../shared/process-observation/tables/process-table-snapshot'
import {
  _resetForegroundAgentIdentityCache,
  resolveVerifiedPosixForegroundAgent,
  resolveVerifiedWindowsForegroundAgent,
  verifyForegroundProcessAgentIdentity
} from './foreground-agent-identity'
import { runForegroundIdentityProbe } from './foreground-process-executable-reader'
import { verifyCachedForegroundExecutableProbe } from './foreground-executable-verification-cache'

const STEP_CODE_LINES = [
  'step - AI coding assistant with read, bash, edit, write tools',
  '  ~/.stepcode/config.toml         Settings: models, compaction, permissions'
]

const SMALLSTEP_LINES = [
  'NAME',
  '  step -- plumbing for distributed systems',
  'USAGE',
  '  step <command> [arguments]'
]

const tempDirs: string[] = []

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-fg-step-identity-'))
  tempDirs.push(dir)
  return dir
}

async function writeFakeCli(dir: string, name: string, lines: readonly string[]): Promise<string> {
  if (process.platform === 'win32') {
    const filePath = path.join(dir, `${name}.cmd`)
    const escapeCmd = (line: string) => line.replace(/([&|<>^])/g, '^$1')
    const body = `${['@echo off', ...lines.map((line) => `echo ${escapeCmd(line)}`)].join('\r\n')}\r\n`
    await writeFile(filePath, body, 'utf8')
    return filePath
  }
  const filePath = path.join(dir, name)
  const body = `${['#!/bin/sh', ...lines.map((line) => `printf '%s\\n' '${line}'`)].join('\n')}\n`
  await writeFile(filePath, body, 'utf8')
  await chmod(filePath, 0o755)
  return filePath
}

function makePosixPaneRows(foreground: {
  pid: number
  command: string
  startTime?: string
}): ProcessTableRow[] {
  return [
    {
      pid: 100,
      ppid: 1,
      pgid: 100,
      tpgid: foreground.pid,
      tty: 'ttys001',
      startTime: 'Fri Dec 11 10:00:00 2026',
      stat: 'Ss',
      command: '-zsh'
    },
    {
      pid: foreground.pid,
      ppid: 100,
      pgid: foreground.pid,
      tpgid: foreground.pid,
      tty: 'ttys001',
      ...(foreground.startTime !== undefined ? { startTime: foreground.startTime } : {}),
      stat: 'S+',
      command: foreground.command
    }
  ]
}

afterEach(async () => {
  _resetForegroundAgentIdentityCache()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('foreground Step Code process identity verification', () => {
  it('accepts verified Step Code and rejects Smallstep or missing incarnation evidence', async () => {
    const stepCodeDir = await createTempDir()
    const smallstepDir = await createTempDir()
    const stepCodePath = await writeFakeCli(stepCodeDir, 'step', STEP_CODE_LINES)
    const smallstepPath = await writeFakeCli(smallstepDir, 'step', SMALLSTEP_LINES)

    const verifiedRows = makePosixPaneRows({
      pid: 201,
      command: 'step',
      startTime: 'Fri Dec 11 10:01:00 2026'
    })
    await expect(
      resolveVerifiedPosixForegroundAgent(verifiedRows, 100, {
        platform: 'darwin',
        readExecutablePath: async () => stepCodePath,
        readStartToken: async () => 'Fri Dec 11 10:01:00 2026'
      })
    ).resolves.toBe('step')

    const smallstepRows = makePosixPaneRows({
      pid: 202,
      command: 'step ca token demo',
      startTime: 'Fri Dec 11 10:02:00 2026'
    })
    await expect(
      resolveVerifiedPosixForegroundAgent(smallstepRows, 100, {
        platform: 'darwin',
        readExecutablePath: async () => smallstepPath,
        readStartToken: async () => 'Fri Dec 11 10:02:00 2026'
      })
    ).resolves.toBeNull()

    // Missing startTime or unreadable executable path fails closed.
    const missingStartRows = makePosixPaneRows({ pid: 203, command: 'step' })
    await expect(
      resolveVerifiedPosixForegroundAgent(missingStartRows, 100, {
        platform: 'darwin',
        readExecutablePath: async () => stepCodePath
      })
    ).resolves.toBeNull()

    await expect(
      resolveVerifiedPosixForegroundAgent(verifiedRows, 100, {
        platform: 'darwin',
        readExecutablePath: async () => null,
        readStartToken: async () => 'Fri Dec 11 10:01:00 2026'
      })
    ).resolves.toBeNull()
  })

  it('invalidates prior Step Code verification on switch to Smallstep and on PID reuse', async () => {
    const stepCodeDir = await createTempDir()
    const smallstepDir = await createTempDir()
    const stepCodePath = await writeFakeCli(stepCodeDir, 'step', STEP_CODE_LINES)
    const smallstepPath = await writeFakeCli(smallstepDir, 'step', SMALLSTEP_LINES)

    // Pane starts with Step Code on PID 301.
    await expect(
      resolveVerifiedPosixForegroundAgent(
        makePosixPaneRows({ pid: 301, command: 'step', startTime: '1000' }),
        100,
        {
          platform: 'linux',
          readStartToken: async () => '1000',
          readExecutablePath: async () => stepCodePath
        }
      )
    ).resolves.toBe('step')

    // Step Code exits and the user runs Smallstep in the same pane on PID 302.
    await expect(
      resolveVerifiedPosixForegroundAgent(
        makePosixPaneRows({ pid: 302, command: 'step', startTime: '2000' }),
        100,
        {
          platform: 'linux',
          readStartToken: async () => '2000',
          readExecutablePath: async () => smallstepPath
        }
      )
    ).resolves.toBeNull()

    // PID 301 is reused later with a different startTime by Smallstep; cached proof for 301@1000 must not apply.
    await expect(
      resolveVerifiedPosixForegroundAgent(
        makePosixPaneRows({ pid: 301, command: 'step', startTime: '3000' }),
        100,
        {
          platform: 'linux',
          readStartToken: async () => '3000',
          readExecutablePath: async () => smallstepPath
        }
      )
    ).resolves.toBeNull()

    // Replacing the executable at the same path or exec'ing Smallstep in place invalidates the prior proof.
    await writeFakeCli(stepCodeDir, 'step', SMALLSTEP_LINES)
    await expect(
      verifyForegroundProcessAgentIdentity(
        { agent: 'step', pid: 301, startToken: '1000', command: 'step' },
        {
          platform: 'linux',
          readExecutablePath: async () => stepCodePath,
          readStartToken: async () => '1000'
        }
      )
    ).resolves.toBe(false)

    // Concurrent PID reuse detected between snapshot and executable read fails closed without probing.
    const probeSpy = vi.fn(async () => true)
    await expect(
      verifyForegroundProcessAgentIdentity(
        { agent: 'step', pid: 301, startToken: '1000', command: 'step' },
        {
          platform: 'linux',
          readExecutablePath: async () => stepCodePath,
          readStartToken: async () => '9999',
          probeExecutable: probeSpy
        }
      )
    ).resolves.toBe(false)
    expect(probeSpy).not.toHaveBeenCalled()
  })

  it('verifies script-runtime Step Code wrappers and rejects Smallstep scripts', async () => {
    const dir = await createTempDir()
    const stepScript = path.join(dir, 'step.mjs')
    const smallstepScript = path.join(dir, 'smallstep', 'step.mjs')
    await writeFile(
      stepScript,
      `console.log(${JSON.stringify(STEP_CODE_LINES.join('\n'))})\n`,
      'utf8'
    )
    const otherDir = await createTempDir()
    const fakeSmallstepScript = path.join(otherDir, 'step.mjs')
    await writeFile(
      fakeSmallstepScript,
      `console.log(${JSON.stringify(SMALLSTEP_LINES.join('\n'))})\n`,
      'utf8'
    )
    void smallstepScript

    const stepRows = makePosixPaneRows({
      pid: 401,
      command: `node --no-warnings "${stepScript}"`,
      startTime: 'Fri Dec 11 10:05:00 2026'
    })
    await expect(
      resolveVerifiedPosixForegroundAgent(stepRows, 100, {
        platform: process.platform === 'win32' ? 'win32' : 'darwin',
        readExecutablePath: async () => process.execPath,
        readStartToken: async () => 'Fri Dec 11 10:05:00 2026'
      })
    ).resolves.toBe('step')

    const smallstepRows = makePosixPaneRows({
      pid: 402,
      command: `node --no-warnings "${fakeSmallstepScript}"`,
      startTime: 'Fri Dec 11 10:06:00 2026'
    })
    await expect(
      resolveVerifiedPosixForegroundAgent(smallstepRows, 100, {
        platform: process.platform === 'win32' ? 'win32' : 'darwin',
        readExecutablePath: async () => process.execPath,
        readStartToken: async () => 'Fri Dec 11 10:06:00 2026'
      })
    ).resolves.toBeNull()
  })

  it('includes the PTY root when exec replaces the shell with Step Code', async () => {
    const dir = await createTempDir()
    const stepPath = await writeFakeCli(dir, 'step', STEP_CODE_LINES)
    const rows: ProcessTableRow[] = [
      {
        pid: 500,
        ppid: 1,
        pgid: 500,
        tpgid: 500,
        tty: 'ttys001',
        startTime: '1000',
        stat: 'S+',
        command: 'step'
      }
    ]
    await expect(
      resolveVerifiedPosixForegroundAgent(rows, 500, {
        platform: 'linux',
        readExecutablePath: async () => stepPath,
        readStartToken: async () => '1000'
      })
    ).resolves.toBe('step')
  })

  it('only verifies Windows foreground agents attached to the pane console', async () => {
    const dir = await createTempDir()
    const stepPath = await writeFakeCli(dir, 'step', STEP_CODE_LINES)
    const rows = [
      {
        pid: 100,
        ppid: 1,
        name: 'powershell.exe',
        command: 'C:/Windows/powershell.exe',
        creationTimeMs: 1_000
      },
      { pid: 200, ppid: 100, name: 'node.exe', command: 'C:/node/node.exe', creationTimeMs: 2_000 },
      { pid: 201, ppid: 100, name: 'step.exe', command: 'C:/step/step.exe', creationTimeMs: 3_000 }
    ]
    const deps = {
      platform: 'win32' as const,
      readExecutablePath: async () => stepPath,
      readStartToken: async (pid: number) => (pid === 201 ? '3000' : null),
      probeExecutable: async () => true
    }

    await expect(
      resolveVerifiedWindowsForegroundAgent(rows, 100, {
        ...deps,
        readConsoleAttachedProcessIds: async () => new Set([100, 200])
      })
    ).resolves.toBeNull()
    await expect(
      resolveVerifiedWindowsForegroundAgent(rows, 100, {
        ...deps,
        readConsoleAttachedProcessIds: async () => null
      })
    ).resolves.toBeNull()
    await expect(
      resolveVerifiedWindowsForegroundAgent(rows, 100, {
        ...deps,
        readConsoleAttachedProcessIds: async () => new Set([100, 200, 201])
      })
    ).resolves.toBe('step')
  })

  it('keeps transient foreground probe failures retryable', async () => {
    const dir = await createTempDir()
    const stepPath = await writeFakeCli(dir, 'step', STEP_CODE_LINES)
    let calls = 0
    const candidate = { agent: 'step' as const, pid: 601, startToken: '1000', command: 'step' }
    const deps = {
      platform: 'linux' as const,
      readExecutablePath: async () => stepPath,
      readStartToken: async () => '1000',
      probeExecutable: async () => {
        calls += 1
        return calls === 1 ? null : true
      }
    }

    await expect(verifyForegroundProcessAgentIdentity(candidate, deps)).resolves.toBe(false)
    await expect(verifyForegroundProcessAgentIdentity(candidate, deps)).resolves.toBe(true)
    expect(calls).toBe(2)
    await expect(
      runForegroundIdentityProbe({
        agent: 'step',
        executablePath: path.join(dir, 'missing-step'),
        probeArgs: ['--help']
      })
    ).resolves.toBeNull()
  })

  it('rejects a candidate whose live incarnation changes while the probe runs', async () => {
    const dir = await createTempDir()
    const stepPath = await writeFakeCli(dir, 'step', STEP_CODE_LINES)
    let startReads = 0
    const candidate = { agent: 'step' as const, pid: 602, startToken: '1000', command: 'step' }

    await expect(
      verifyForegroundProcessAgentIdentity(candidate, {
        platform: 'linux',
        readExecutablePath: async () => stepPath,
        readStartToken: async () => {
          startReads += 1
          return startReads === 1 ? '1000' : '2000'
        },
        probeExecutable: async () => true
      })
    ).resolves.toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'invalidates foreground wrapper cache when runtime env-file dependencies change',
    async () => {
      const dir = await createTempDir()
      const stepScript = path.join(dir, 'step.mjs')
      const envFile = path.join(dir, 'step.env')
      await writeFile(
        stepScript,
        `console.log(${JSON.stringify(STEP_CODE_LINES.join('\n'))})\n`,
        'utf8'
      )
      const candidate = {
        agent: 'step' as const,
        pid: 603,
        startToken: '1000',
        command: `node --env-file "${envFile}" "${stepScript}"`
      }
      const deps = {
        platform: 'linux' as const,
        readExecutablePath: async () => process.execPath,
        readStartToken: async () => '1000'
      }

      await expect(verifyForegroundProcessAgentIdentity(candidate, deps)).resolves.toBe(false)
      await writeFile(envFile, '\n', 'utf8')
      await expect(verifyForegroundProcessAgentIdentity(candidate, deps)).resolves.toBe(true)
    }
  )

  it('keeps the shared probe timeout independent from a caller deadline', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(0)
      let probeCalls = 0
      const probeStarted = Promise.withResolvers<void>()
      const probeResult = Promise.withResolvers<boolean | null>()
      const probeExecutable = async (args: {
        agent: string
        executablePath: string
        probeArgs: readonly string[]
        timeoutMs?: number
      }) => {
        probeCalls += 1
        probeStarted.resolve()
        if (args.timeoutMs !== undefined) {
          return null
        }
        return await probeResult.promise
      }
      const base = {
        cacheKey: 'shared-probe-timeout',
        agent: 'step' as const,
        executablePath: '/fake/step',
        probeArgs: ['--help'],
        probeExecutable
      }
      const shortDeadline = verifyCachedForegroundExecutableProbe({
        ...base,
        deadlineMs: 150
      })
      await probeStarted.promise
      const normalInspection = verifyCachedForegroundExecutableProbe(base)

      await vi.advanceTimersByTimeAsync(150)
      await expect(shortDeadline).resolves.toBe(false)
      probeResult.resolve(true)
      await expect(normalInspection).resolves.toBe(true)
      expect(probeCalls).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
