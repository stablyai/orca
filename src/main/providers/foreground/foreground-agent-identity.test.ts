import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, assert, describe, expect, it, vi } from 'vitest'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import {
  _resetForegroundAgentIdentityCache,
  resolveVerifiedPosixForegroundAgentProof,
  resolveVerifiedTtyGroupForegroundAgentProof,
  resolveVerifiedWindowsForegroundAgentProof,
  verifyForegroundProcessAgentIdentity
} from './foreground-agent-identity'
import type { VerifiedForegroundProcessProof } from './verified-foreground-process-proof'

type ScanGate = {
  target: string | null
  entered: PromiseWithResolvers<void> | null
  release: PromiseWithResolvers<void> | null
  opens: number
}

const scanGate = vi.hoisted((): ScanGate => ({
  target: null,
  entered: null,
  release: null,
  opens: 0
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const open = async (
    filePath: Parameters<typeof actual.open>[0],
    flags?: Parameters<typeof actual.open>[1]
  ) => {
    if (scanGate.target !== null && filePath === scanGate.target) {
      scanGate.opens += 1
      scanGate.entered?.resolve()
      if (scanGate.release) {
        await scanGate.release.promise
      }
    }
    return await actual.open(filePath, flags)
  }
  return { ...actual, open }
})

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

async function writeStepCli(lines: readonly string[] = STEP_CODE_LINES): Promise<string> {
  return writeFakeCli(await createTempDir(), 'step', lines)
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

async function readAgentName<Args extends unknown[]>(
  resolve: (...args: Args) => Promise<VerifiedForegroundProcessProof | null>,
  ...args: Args
): Promise<string | null> {
  return (await resolve(...args))?.verifiedForegroundAgent ?? null
}

function posixStepDeps(executablePath: string, startTime = '1000') {
  return {
    platform: 'linux' as const,
    readExecutablePath: async () => executablePath,
    readStartToken: async () => startTime,
    readProcessArgv: async () => ['step']
  }
}

function expectStepProcessKey(proof: VerifiedForegroundProcessProof | null): string {
  expect(proof?.verifiedForegroundAgent).toBe('step')
  const key = proof?.verifiedForegroundProcessKey
  expect(key).toBeTruthy()
  assert(key)
  return key
}

afterEach(async () => {
  scanGate.target = null
  scanGate.entered = null
  scanGate.release = null
  scanGate.opens = 0
  _resetForegroundAgentIdentityCache()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('foreground Step Code process identity verification', () => {
  it('accepts verified Step Code and rejects Smallstep or missing incarnation evidence', async () => {
    const stepCodePath = await writeStepCli()
    const smallstepPath = await writeStepCli(SMALLSTEP_LINES)

    const verifiedRows = makePosixPaneRows({
      pid: 201,
      command: 'step',
      startTime: 'Fri Dec 11 10:01:00 2026'
    })
    await expect(
      readAgentName(resolveVerifiedPosixForegroundAgentProof, verifiedRows, 100, {
        platform: 'darwin',
        readExecutablePath: async () => stepCodePath,
        readStartToken: async () => 'Fri Dec 11 10:01:00 2026',
        readProcessArgv: async () => ['step'],
        readFreshSnapshot: async () => verifiedRows
      })
    ).resolves.toBe('step')

    const smallstepRows = makePosixPaneRows({
      pid: 202,
      command: 'step ca token demo',
      startTime: 'Fri Dec 11 10:02:00 2026'
    })
    await expect(
      readAgentName(resolveVerifiedPosixForegroundAgentProof, smallstepRows, 100, {
        platform: 'darwin',
        readExecutablePath: async () => smallstepPath,
        readStartToken: async () => 'Fri Dec 11 10:02:00 2026',
        readProcessArgv: async () => ['step', 'ca', 'token', 'demo']
      })
    ).resolves.toBeNull()

    // Missing startTime or unreadable executable path fails closed.
    const missingStartRows = makePosixPaneRows({ pid: 203, command: 'step' })
    await expect(
      readAgentName(resolveVerifiedPosixForegroundAgentProof, missingStartRows, 100, {
        platform: 'darwin',
        readExecutablePath: async () => stepCodePath,
        readProcessArgv: async () => ['step']
      })
    ).resolves.toBeNull()

    await expect(
      readAgentName(resolveVerifiedPosixForegroundAgentProof, verifiedRows, 100, {
        platform: 'darwin',
        readExecutablePath: async () => null,
        readStartToken: async () => 'Fri Dec 11 10:01:00 2026',
        readProcessArgv: async () => ['step']
      })
    ).resolves.toBeNull()
  })

  it('invalidates prior Step Code verification on switch to Smallstep and on PID reuse', async () => {
    const stepCodePath = await writeStepCli()
    const smallstepPath = await writeStepCli(SMALLSTEP_LINES)

    // Pane starts with Step Code on PID 301.
    const firstStepRows = makePosixPaneRows({ pid: 301, command: 'step', startTime: '1000' })
    await expect(
      readAgentName(resolveVerifiedPosixForegroundAgentProof, firstStepRows, 100, {
        ...posixStepDeps(stepCodePath),
        readFreshSnapshot: async () => firstStepRows
      })
    ).resolves.toBe('step')

    // Step Code exits and the user runs Smallstep in the same pane on PID 302.
    await expect(
      readAgentName(
        resolveVerifiedPosixForegroundAgentProof,
        makePosixPaneRows({ pid: 302, command: 'step', startTime: '2000' }),
        100,
        posixStepDeps(smallstepPath, '2000')
      )
    ).resolves.toBeNull()

    // PID 301 is reused later with a different startTime by Smallstep; cached proof for 301@1000 must not apply.
    await expect(
      readAgentName(
        resolveVerifiedPosixForegroundAgentProof,
        makePosixPaneRows({ pid: 301, command: 'step', startTime: '3000' }),
        100,
        posixStepDeps(smallstepPath, '3000')
      )
    ).resolves.toBeNull()

    // Replacing the executable at the same path or exec'ing Smallstep in place invalidates the prior proof.
    await writeFakeCli(path.dirname(stepCodePath), 'step', SMALLSTEP_LINES)
    await expect(
      verifyForegroundProcessAgentIdentity(
        { agent: 'step', pid: 301, startToken: '1000', command: 'step' },
        posixStepDeps(stepCodePath)
      )
    ).resolves.toBe(false)

    // Concurrent PID reuse detected between snapshot and executable read fails closed without reading argv.
    const argvSpy = vi.fn(async () => ['step'])
    await expect(
      verifyForegroundProcessAgentIdentity(
        { agent: 'step', pid: 301, startToken: '1000', command: 'step' },
        {
          ...posixStepDeps(stepCodePath),
          readStartToken: async () => '9999',
          readProcessArgv: argvSpy
        }
      )
    ).resolves.toBe(false)
    expect(argvSpy).not.toHaveBeenCalled()
  })

  it('verifies script-runtime Step Code wrappers and rejects Smallstep or missing scripts', async () => {
    const stepScript = path.join(await createTempDir(), 'step.mjs')
    await writeFile(stepScript, STEP_CODE_LINES.join('\n'), 'utf8')
    const otherDir = await createTempDir()
    const fakeSmallstepScript = path.join(otherDir, 'step.mjs')
    await writeFile(fakeSmallstepScript, SMALLSTEP_LINES.join('\n'), 'utf8')
    const missingStepScript = path.join(otherDir, 'missing', 'step.mjs')

    const stepRows = makePosixPaneRows({
      pid: 401,
      command: `node --no-warnings "${stepScript}"`,
      startTime: 'Fri Dec 11 10:05:00 2026'
    })
    await expect(
      readAgentName(resolveVerifiedPosixForegroundAgentProof, stepRows, 100, {
        platform: process.platform === 'win32' ? 'win32' : 'darwin',
        readExecutablePath: async () => process.execPath,
        readStartToken: async () => 'Fri Dec 11 10:05:00 2026',
        readProcessArgv: async () => ['node', '--no-warnings', stepScript],
        readFreshSnapshot: async () => stepRows
      })
    ).resolves.toBe('step')

    const smallstepRows = makePosixPaneRows({
      pid: 402,
      command: `node --no-warnings "${fakeSmallstepScript}"`,
      startTime: 'Fri Dec 11 10:06:00 2026'
    })
    await expect(
      readAgentName(resolveVerifiedPosixForegroundAgentProof, smallstepRows, 100, {
        platform: process.platform === 'win32' ? 'win32' : 'darwin',
        readExecutablePath: async () => process.execPath,
        readStartToken: async () => 'Fri Dec 11 10:06:00 2026',
        readProcessArgv: async () => ['node', '--no-warnings', fakeSmallstepScript]
      })
    ).resolves.toBeNull()

    const missingRows = makePosixPaneRows({
      pid: 403,
      command: `node --no-warnings "${missingStepScript}"`,
      startTime: 'Fri Dec 11 10:07:00 2026'
    })
    await expect(
      readAgentName(resolveVerifiedPosixForegroundAgentProof, missingRows, 100, {
        platform: process.platform === 'win32' ? 'win32' : 'darwin',
        readExecutablePath: async () => process.execPath,
        readStartToken: async () => 'Fri Dec 11 10:07:00 2026',
        readProcessArgv: async () => ['node', '--no-warnings', missingStepScript]
      })
    ).resolves.toBeNull()
  })

  it('includes the PTY root when exec replaces the shell with Step Code', async () => {
    const stepPath = await writeStepCli()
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
      readAgentName(resolveVerifiedPosixForegroundAgentProof, rows, 500, {
        ...posixStepDeps(stepPath),
        readFreshSnapshot: async () => rows
      })
    ).resolves.toBe('step')
  })

  it('accepts a spaced Step Code script path using exact POSIX argv on panes and PTY groups', async () => {
    if (process.platform === 'win32') {
      return
    }
    const spacedDir = path.join(await createTempDir(), 'space path')
    await mkdir(spacedDir)
    const stepScript = path.join(spacedDir, 'step.js')
    await writeFile(stepScript, STEP_CODE_LINES.join('\n'), 'utf8')
    const rows = [
      ...makePosixPaneRows({
        pid: 801,
        command: `node ${stepScript} --hold`,
        startTime: '1000'
      }),
      {
        pid: 809,
        ppid: 801,
        pgid: 801,
        tpgid: 801,
        tty: 'ttys001',
        startTime: '1001',
        stat: 'S+',
        command: 'sleep 30'
      }
    ]
    const readArgv = vi.fn(async (pid: number) =>
      pid === 801 ? ['node', stepScript, '--hold'] : null
    )
    const deps = {
      ...posixStepDeps(process.execPath),
      readProcessArgv: readArgv,
      readFreshSnapshot: async () => rows
    }
    await expect(
      readAgentName(resolveVerifiedPosixForegroundAgentProof, rows, 100, deps)
    ).resolves.toBe('step')
    expect(readArgv).toHaveBeenCalledWith(801)
    expect(readArgv.mock.calls.every(([pid]) => pid === 801)).toBe(true)

    await expect(
      readAgentName(resolveVerifiedTtyGroupForegroundAgentProof, rows, 801, deps)
    ).resolves.toBe('step')
    const ttyGroupProof = await resolveVerifiedTtyGroupForegroundAgentProof(rows, 801, deps)
    expectStepProcessKey(ttyGroupProof)
    expect(readArgv.mock.calls.every(([pid]) => pid === 801)).toBe(true)

    const wrapper = path.join(spacedDir, 'step-wrapper.mjs')
    await writeFile(wrapper, STEP_CODE_LINES.join('\n'), 'utf8')
    const runtime = path.join(spacedDir, 'node-real')
    const target = { runtime: 'node', executablePath: runtime, scriptPath: wrapper }
    const wrappedRows = makePosixPaneRows({
      pid: 805,
      command: `${runtime} --no-warnings ${wrapper} --hold`,
      startTime: '1000'
    })
    const wrapped = {
      ...posixStepDeps(runtime),
      stepScriptTarget: target,
      readProcessArgv: async () => [runtime, '--no-warnings', wrapper, '--hold'],
      readFreshSnapshot: async () => wrappedRows
    }
    await expect(
      readAgentName(resolveVerifiedPosixForegroundAgentProof, wrappedRows, 100, wrapped)
    ).resolves.toBe('step')
    await expect(
      readAgentName(resolveVerifiedTtyGroupForegroundAgentProof, wrappedRows, 805, wrapped)
    ).resolves.toBe('step')
    await expect(
      resolveVerifiedPosixForegroundAgentProof(wrappedRows, 100, {
        ...wrapped,
        readExecutablePath: async () => process.execPath
      })
    ).resolves.toBeNull()
    await expect(
      resolveVerifiedPosixForegroundAgentProof(wrappedRows, 100, {
        ...wrapped,
        readProcessArgv: async () => [runtime, stepScript, '--prompt', wrapper]
      })
    ).resolves.toBeNull()
    for (const argv of [['/opt/step'], ['/bin/node', '/opt/step.mjs']]) {
      const shared = [
        ...wrappedRows,
        { ...wrappedRows[1], pid: 806, ppid: 805, command: argv.join(' '), startTime: '1001' }
      ]
      const competing = {
        ...wrapped,
        readProcessArgv: async (pid: number) => (pid === 806 ? argv : wrapped.readProcessArgv()),
        readFreshSnapshot: async () => shared
      }
      await expect(
        resolveVerifiedTtyGroupForegroundAgentProof(shared, 805, competing)
      ).resolves.toBeNull()
      await expect(
        resolveVerifiedTtyGroupForegroundAgentProof(wrappedRows, 805, competing)
      ).resolves.toBeNull()
      await expect(
        resolveVerifiedPosixForegroundAgentProof(wrappedRows, 100, competing)
      ).resolves.toBeNull()
    }
    await writeFile(wrapper, SMALLSTEP_LINES.join('\n'), 'utf8')
    await expect(
      resolveVerifiedPosixForegroundAgentProof(wrappedRows, 100, wrapped)
    ).resolves.toBeNull()

    const unreadableRows = makePosixPaneRows({
      pid: 802,
      command: `node ${stepScript} --hold`,
      startTime: '1000'
    })
    const unreadableDeps = { ...deps, readProcessArgv: async () => null }
    await expect(
      readAgentName(resolveVerifiedPosixForegroundAgentProof, unreadableRows, 100, unreadableDeps)
    ).resolves.toBeNull()
    await expect(
      readAgentName(
        resolveVerifiedTtyGroupForegroundAgentProof,
        unreadableRows,
        802,
        unreadableDeps
      )
    ).resolves.toBeNull()
  })

  it.skipIf(process.platform === 'win32')('deepest Step row and ties', async () => {
    const stepPath = await writeStepCli()
    const rows = makePosixPaneRows({ pid: 850, command: 'step', startTime: '850' })
    const child = (pid: number, ppid = 850) => ({ ...rows[1], pid, ppid, startTime: String(pid) })
    const deps = { ...posixStepDeps(stepPath), readStartToken: async (pid: number) => String(pid) }
    const tty = (r: ProcessTableRow[]) =>
      resolveVerifiedTtyGroupForegroundAgentProof(r, 850, {
        ...deps,
        readFreshSnapshot: async () => r
      })
    const all = [...rows, child(851), child(852), child(853, 851)]
    const key = expectStepProcessKey(await tty(all.slice(0, 3)))
    expect(expectStepProcessKey(await tty(all.slice(0, 3).toReversed()))).toBe(key)
    await expect(tty(all.slice(0, 4))).resolves.toBeNull()
    await expect(tty(all.slice(0, 4).toReversed())).resolves.toBeNull()
    const allKey = expectStepProcessKey(await tty(all))
    expect(expectStepProcessKey(await tty(all.toReversed()))).toBe(allKey)
  })

  it('rejects an unrelated script that only mentions step.js in its arguments or path', async () => {
    if (process.platform === 'win32') {
      return
    }
    const spacedDir = path.join(await createTempDir(), 'space path')
    await mkdir(spacedDir)
    const unrelatedScript = path.join(spacedDir, 'unrelated.js')
    await writeFile(unrelatedScript, STEP_CODE_LINES.join('\n'), 'utf8')
    const rows = makePosixPaneRows({
      pid: 803,
      command: `node ${unrelatedScript} --prompt step.js --hold`,
      startTime: '1000'
    })
    const readArgv = vi.fn(async (pid: number) =>
      pid === 803 ? ['node', unrelatedScript, '--prompt', 'step.js', '--hold'] : null
    )
    const deps = {
      ...posixStepDeps(process.execPath),
      readProcessArgv: readArgv,
      readFreshSnapshot: async () => rows
    }
    await expect(
      readAgentName(resolveVerifiedPosixForegroundAgentProof, rows, 100, deps)
    ).resolves.toBeNull()
    expect(readArgv).toHaveBeenCalledWith(803)
    await expect(
      readAgentName(resolveVerifiedTtyGroupForegroundAgentProof, rows, 803, deps)
    ).resolves.toBeNull()

    const unrelatedPathRows = makePosixPaneRows({
      pid: 804,
      command: `node ${path.join(path.dirname(spacedDir), 'step.js', 'other.js')} --hold`,
      startTime: '1000'
    })
    const pathArgv = vi.fn(async () => ['node', 'fake'])
    await expect(
      readAgentName(resolveVerifiedPosixForegroundAgentProof, unrelatedPathRows, 100, {
        ...deps,
        readProcessArgv: pathArgv
      })
    ).resolves.toBeNull()
    expect(pathArgv).not.toHaveBeenCalled()
  })

  it('rejects a POSIX foreground candidate that loses the foreground or evidence during async verification', async () => {
    const stepPath = await writeStepCli()
    const initialRows = makePosixPaneRows({ pid: 701, command: 'step', startTime: '1000' })
    const deps = posixStepDeps(stepPath)
    const resolveFresh = (readFreshSnapshot: () => Promise<readonly ProcessTableRow[] | null>) =>
      readAgentName(resolveVerifiedPosixForegroundAgentProof, initialRows, 100, {
        ...deps,
        readFreshSnapshot
      })

    // Another job takes the foreground while verification runs; PID 701 stays alive with the same start time.
    const lostForeground = [
      ...makePosixPaneRows({ pid: 702, command: 'sleep 30', startTime: '2000' }),
      { ...initialRows[1], tpgid: 702 }
    ]
    await expect(resolveFresh(async () => lostForeground)).resolves.toBeNull()

    // Same agent pid, but a different command or start token in the fresh snapshot is not the same selection.
    await expect(
      resolveFresh(async () =>
        makePosixPaneRows({ pid: 701, command: 'step --model other', startTime: '1000' })
      )
    ).resolves.toBeNull()
    await expect(
      resolveFresh(async () => makePosixPaneRows({ pid: 701, command: 'step', startTime: '1001' }))
    ).resolves.toBeNull()

    // Transient fresh snapshot failures yield no verification.
    await expect(resolveFresh(async () => null)).resolves.toBeNull()
    await expect(
      resolveFresh(async () => {
        throw new Error('ps failed')
      })
    ).resolves.toBeNull()
  })

  it('only verifies Windows foreground agents attached to the pane console', async () => {
    const stepPath = await writeStepCli()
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
      readStartToken: async (pid: number) => (pid === 201 ? '3000' : null)
    }

    await expect(
      readAgentName(resolveVerifiedWindowsForegroundAgentProof, rows, 100, {
        ...deps,
        readConsoleAttachedProcessIds: async () => new Set([100, 200])
      })
    ).resolves.toBeNull()
    await expect(
      readAgentName(resolveVerifiedWindowsForegroundAgentProof, rows, 100, {
        ...deps,
        readConsoleAttachedProcessIds: async () => null
      })
    ).resolves.toBeNull()
    await expect(
      readAgentName(resolveVerifiedWindowsForegroundAgentProof, rows, 100, {
        ...deps,
        readConsoleAttachedProcessIds: async () => new Set([100, 200, 201])
      })
    ).resolves.toBe('step')

    const competing = { ...rows[2], pid: 202, creationTimeMs: 5_000 }
    const resolveChangedConsole = (confirmed: number[]) => {
      const membership = [new Set([100, 201]), new Set(confirmed)]
      return readAgentName(
        resolveVerifiedWindowsForegroundAgentProof,
        [{ ...rows[0], creationTimeMs: undefined }, ...rows.slice(1), competing],
        100,
        { ...deps, readConsoleAttachedProcessIds: async () => membership.shift() ?? null }
      )
    }
    await expect(resolveChangedConsole([100, 200])).resolves.toBeNull()
    await expect(resolveChangedConsole([100, 201, 202])).resolves.toBeNull()
    await expect(resolveChangedConsole([100, 201, 203])).resolves.toBeNull()
    await expect(resolveChangedConsole([100, 200, 201])).resolves.toBe('step')
  })

  it('keeps transient foreground verification failures retryable', async () => {
    const stepPath = await writeStepCli()
    const candidate = { agent: 'step' as const, pid: 601, startToken: '1000', command: 'step' }
    const verify = (readProcessArgv: () => Promise<readonly string[] | null>) =>
      verifyForegroundProcessAgentIdentity(candidate, {
        ...posixStepDeps(stepPath),
        readProcessArgv
      })
    let argvCalls = 0

    await expect(
      verify(async () => {
        argvCalls += 1
        throw new Error('transient argv failure')
      })
    ).resolves.toBe(false)

    await writeFakeCli(path.dirname(stepPath), 'step', STEP_CODE_LINES)
    await expect(
      verify(async () => {
        argvCalls += 1
        return ['step']
      })
    ).resolves.toBe(true)
    expect(argvCalls).toBe(3)
  })

  it('rejects a candidate whose live incarnation or executable changes while verification runs', async () => {
    const stepPath = await writeStepCli()
    const otherPath = await writeFakeCli(path.dirname(stepPath), 'step-other', STEP_CODE_LINES)
    let startReads = 0
    const candidate = { agent: 'step' as const, pid: 602, startToken: '1000', command: 'step' }

    await expect(
      verifyForegroundProcessAgentIdentity(candidate, {
        ...posixStepDeps(stepPath),
        readStartToken: async () => {
          startReads += 1
          return startReads === 1 ? '1000' : '2000'
        }
      })
    ).resolves.toBe(false)

    let execReads = 0
    await expect(
      verifyForegroundProcessAgentIdentity(
        { agent: 'step', pid: 604, startToken: '1000', command: 'step' },
        {
          ...posixStepDeps(stepPath),
          readExecutablePath: async () => {
            execReads += 1
            return execReads === 1 ? stepPath : otherPath
          }
        }
      )
    ).resolves.toBe(false)

    const wrapperCandidate = {
      agent: 'step' as const,
      pid: 608,
      startToken: '1000',
      command: `node ${stepPath}`,
      exactArgv: ['node', stepPath]
    }
    const wrapperDeps = posixStepDeps(process.execPath)
    await expect(
      verifyForegroundProcessAgentIdentity(wrapperCandidate, {
        ...wrapperDeps,
        readProcessArgv: async () => ['node', otherPath]
      })
    ).resolves.toBe(false)
    await expect(
      verifyForegroundProcessAgentIdentity(wrapperCandidate, {
        ...wrapperDeps,
        readProcessArgv: async () => null
      })
    ).resolves.toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'tracks runtime env-file dependencies and relative script paths',
    async () => {
      const dir = await createTempDir()
      const stepScript = path.join(dir, 'step.mjs')
      const envFile = path.join(dir, 'step.env')
      await writeFile(stepScript, STEP_CODE_LINES.join('\n'), 'utf8')
      const candidate = {
        agent: 'step' as const,
        pid: 603,
        startToken: '1000',
        command: `node --env-file "${envFile}" "${stepScript}"`
      }
      const deps = {
        ...posixStepDeps(process.execPath),
        readProcessArgv: async () => ['node', '--env-file', envFile, stepScript]
      }

      await expect(verifyForegroundProcessAgentIdentity(candidate, deps)).resolves.toBe(false)
      await writeFile(envFile, '\n', 'utf8')
      await expect(verifyForegroundProcessAgentIdentity(candidate, deps)).resolves.toBe(true)

      await writeFile(path.join(dir, 'relative.env'), '\n', 'utf8')
      await expect(
        verifyForegroundProcessAgentIdentity(
          {
            agent: 'step',
            pid: 604,
            startToken: '1000',
            command: 'node --env-file relative.env ./step.mjs'
          },
          {
            ...deps,
            readProcessCwd: async () => dir,
            readProcessArgv: async () => ['node', '--env-file', 'relative.env', './step.mjs']
          }
        )
      ).resolves.toBe(true)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'resolves a literal tilde script path against process cwd without expanding home twice',
    async () => {
      const dir = await createTempDir()
      const literalDir = path.join(dir, '~')
      await mkdir(literalDir)
      await writeFile(path.join(literalDir, 'step.mjs'), STEP_CODE_LINES.join('\n'), 'utf8')
      await expect(
        verifyForegroundProcessAgentIdentity(
          { agent: 'step', pid: 605, startToken: '1000', command: 'node ~/step.mjs' },
          {
            ...posixStepDeps(process.execPath),
            readProcessCwd: async () => dir,
            readProcessArgv: async () => ['node', '~/step.mjs']
          }
        )
      ).resolves.toBe(true)
    }
  )

  it('bounds a caller deadline without cancelling or poisoning independent ordinary reads', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(0)
      const stepPath = await writeStepCli()
      const candidate = { agent: 'step' as const, pid: 606, startToken: '1000', command: 'step' }
      const deps = posixStepDeps(stepPath)
      scanGate.target = await realpath(stepPath)
      scanGate.entered = Promise.withResolvers<void>()
      scanGate.release = Promise.withResolvers<void>()
      scanGate.opens = 0

      const deadlineCaller = verifyForegroundProcessAgentIdentity(candidate, {
        ...deps,
        deadlineMs: 150
      })
      await scanGate.entered.promise
      const ordinaryCaller = verifyForegroundProcessAgentIdentity(candidate, deps)
      await vi.advanceTimersByTimeAsync(150)
      await expect(deadlineCaller).resolves.toBe(false)
      scanGate.release.resolve()
      await expect(ordinaryCaller).resolves.toBe(true)
      expect(scanGate.opens).toBe(1)
      await expect(verifyForegroundProcessAgentIdentity(candidate, deps)).resolves.toBe(true)
    } finally {
      scanGate.release?.resolve()
      vi.useRealTimers()
    }
  })

  it('handles a late shared read rejection after a caller deadline', async () => {
    const late = Promise.withResolvers<readonly string[] | null>()
    vi.useFakeTimers()
    try {
      vi.setSystemTime(0)
      const stepPath = await writeStepCli()
      const candidate = { agent: 'step' as const, pid: 607, startToken: '1000', command: 'step' }
      const started = Promise.withResolvers<void>()
      let first = true
      const deps = {
        ...posixStepDeps(stepPath),
        readProcessArgv: async (): Promise<readonly string[] | null> => {
          if (first) {
            first = false
            started.resolve()
            return await late.promise
          }
          return ['step']
        }
      }
      const timed = verifyForegroundProcessAgentIdentity(candidate, {
        ...deps,
        deadlineMs: 150
      })
      await started.promise
      await vi.advanceTimersByTimeAsync(150)
      await expect(timed).resolves.toBe(false)
      late.reject(new Error('gone'))
      await vi.advanceTimersByTimeAsync(0)
      await expect(verifyForegroundProcessAgentIdentity(candidate, deps)).resolves.toBe(true)
    } finally {
      late.resolve(null)
      vi.useRealTimers()
    }
  })

  it('derives stable process keys per process and changes them across processes and PID reuse', async () => {
    const stepPath = await writeStepCli()
    const proofFor = (pid: number, startTime: string) => {
      const rows = makePosixPaneRows({ pid, command: 'step', startTime })
      return resolveVerifiedPosixForegroundAgentProof(rows, 100, {
        ...posixStepDeps(stepPath, startTime),
        readFreshSnapshot: async () => rows
      })
    }
    const first = expectStepProcessKey(await proofFor(901, '1000'))
    const stable = expectStepProcessKey(await proofFor(901, '1000'))
    const other = expectStepProcessKey(await proofFor(902, '1000'))
    const reused = expectStepProcessKey(await proofFor(901, '3000'))
    expect(stable).toBe(first)
    expect(other).not.toBe(first)
    expect(reused).not.toBe(first)
    await expect(
      resolveVerifiedPosixForegroundAgentProof(
        makePosixPaneRows({ pid: 903, command: 'step', startTime: '4000' }),
        100,
        { ...posixStepDeps(stepPath), readStartToken: async () => '9999' }
      )
    ).resolves.toBeNull()
  })

  it('bounds tty verification by the caller deadline while argv is unread', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(0)
      const stepScript = path.join(await createTempDir(), 'space path', 'step.mjs')
      const rows = makePosixPaneRows({
        pid: 810,
        command: `node "${stepScript}"`,
        startTime: '1000'
      })
      const argv = Promise.withResolvers<readonly string[] | null>()
      const pending = resolveVerifiedTtyGroupForegroundAgentProof(rows, 810, {
        ...posixStepDeps(process.execPath),
        readProcessArgv: () => argv.promise,
        readFreshSnapshot: async () => rows,
        deadlineMs: 150
      })
      await vi.advanceTimersByTimeAsync(150)
      await expect(pending).resolves.toBeNull()
      argv.resolve(null)
      await vi.advanceTimersByTimeAsync(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
