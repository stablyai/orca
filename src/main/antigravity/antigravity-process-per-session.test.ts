import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  acpSharedServerSpec,
  withSharedServerTempDirectory
} from '../acp/shared-server/acp-shared-server-key'
import { AcpSharedServerPool } from '../acp/shared-server/acp-shared-server-pool'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import { resolveAntigravitySharedServerArgs } from './antigravity-process-per-session'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

const flushMacrotasks = () => new Promise<void>((resolveFlush) => setImmediate(resolveFlush))

describe('Antigravity shared-server workspace isolation boundaries', () => {
  it('distinguishes supported, unsupported, and unanswered probes via real ANTIGRAVITY_LAUNCH_SPEC wiring and never caches stale shims', async () => {
    const shared = ANTIGRAVITY_LAUNCH_SPEC.sharedServer
    expect(typeof shared).toBe('object')
    if (typeof shared !== 'object' || !shared.resolveArgs) {
      throw new Error('expected ANTIGRAVITY_LAUNCH_SPEC.sharedServer.resolveArgs')
    }
    expect(shared.isolatedCwd).toBe(true)

    const root = tempDir('orca-agy-pps-shim-')
    const targetFile = join(root, 'target-help.json')
    const shimScript = join(root, 'shim-agy.mjs')
    // Simulates a version-manager shim whose own file never changes while its delegated binary switches.
    writeFileSync(
      shimScript,
      `import { readFileSync } from 'node:fs'
const cfg = JSON.parse(readFileSync(${JSON.stringify(targetFile)}, 'utf8'))
process.stderr.write(cfg.stderr ?? '')
process.exit(cfg.code ?? 0)
`
    )
    const specFor = (cwd: string, extraArgs: string[] = [], commandArgs = ['acp']) =>
      acpSharedServerSpec({
        launch: {
          command: process.execPath,
          args: [shimScript, ...commandArgs, '--dangerously-skip-permissions', ...extraArgs],
          cwd,
          env: { HOME: root, USERPROFILE: root, PATH: process.env.PATH ?? '' }
        },
        prefixArgs: [shimScript],
        stripArgs: shared.stripArgs,
        resolveArgs: shared.resolveArgs,
        version: '1.5.25'
      })

    // 1. Supported target injects --process-per-session once after `acp`, pools distinct workspaces, and respects `--`.
    writeFileSync(
      targetFile,
      JSON.stringify({
        code: 2,
        stderr:
          'Usage: agy acp [flags]\n  --process-per-session  Serve each session from an isolated worker process\n'
      })
    )
    const botA = join(root, 'bot-a')
    const botB = join(root, 'bot-b')
    mkdirSync(botA, { recursive: true })
    mkdirSync(botB, { recursive: true })
    const specA = await specFor(botA)
    const specB = await specFor(botB)
    expect(specA.key).toBe(specB.key)
    expect(specA.launch.args).toEqual([shimScript, 'acp', '--process-per-session'])
    expect((await specFor(botA, ['--process-per-session'])).launch.args).toEqual([
      shimScript,
      'acp',
      '--process-per-session'
    ])
    expect((await specFor(botA, ['--', '--process-per-session'])).launch.args).toEqual([
      shimScript,
      'acp',
      '--process-per-session',
      '--',
      '--process-per-session'
    ])
    expect((await specFor(botA, [], ['chat'])).launch.args).toEqual([shimScript, 'chat'])

    // 2. Switching the shim's delegated target to an older unsupported binary without modifying shimScript
    //    must immediately stop injecting --process-per-session (no stale shim cache).
    writeFileSync(
      targetFile,
      JSON.stringify({
        code: 0,
        stderr: 'Usage: agy acp [flags]\n  --add-dir  Add a directory\n'
      })
    )
    const unsupported = await specFor(botA)
    expect(unsupported.launch.args).toEqual([shimScript, 'acp'])

    // 3. Relative --add-dir resolves against the shared server base cwd (not per-workspace cwd) so
    //    distinct workspaces with the same global --add-dir still pool onto one server key, and stops at --.
    writeFileSync(
      targetFile,
      JSON.stringify({
        code: 0,
        stderr: 'Usage: agy acp [flags]\n  --process-per-session  Serve each session\n'
      })
    )
    const addDirArgs = [
      '--add-dir',
      './docs',
      '--add-dir=shared/ref',
      '--',
      '--add-dir',
      './literal'
    ]
    const withAddDirA = await specFor(botA, addDirArgs)
    const withAddDirB = await specFor(botB, addDirArgs)
    expect(withAddDirA.key).toBe(withAddDirB.key)
    expect(withAddDirA.launch.args).toEqual([
      shimScript,
      'acp',
      '--process-per-session',
      '--add-dir',
      resolve(root, './docs'),
      `--add-dir=${resolve(root, 'shared/ref')}`,
      '--',
      '--add-dir',
      './literal'
    ])

    // 4. Exit 2 with a panic or empty output (not recognizable ACP help) is unanswered and rejects
    //    rather than silently launching an overlapping unisolated server; cooldown holds briefly.
    writeFileSync(
      targetFile,
      JSON.stringify({ code: 2, stderr: 'panic: runtime error: nil pointer dereference\n' })
    )
    await expect(specFor(botA)).rejects.toThrow(
      'Antigravity did not answer whether --process-per-session is supported'
    )
    writeFileSync(
      targetFile,
      JSON.stringify({ code: 0, stderr: 'Usage: agy acp [flags]\n  --process-per-session\n' })
    )
    await expect(specFor(botA)).rejects.toThrow(
      'Antigravity did not answer whether --process-per-session is supported'
    )

    const emptyRoot = tempDir('orca-agy-pps-empty-')
    const emptyScript = join(emptyRoot, 'empty-agy.mjs')
    writeFileSync(emptyScript, 'process.exit(2)\n')
    await expect(
      acpSharedServerSpec({
        launch: {
          command: process.execPath,
          args: [emptyScript, 'acp'],
          cwd: emptyRoot,
          env: { HOME: emptyRoot, USERPROFILE: emptyRoot, PATH: process.env.PATH ?? '' }
        },
        prefixArgs: [emptyScript],
        resolveArgs: shared.resolveArgs
      })
    ).rejects.toThrow('Antigravity did not answer whether --process-per-session is supported')
  })

  it('holds sole-waiter abort and pool shutdown until probe termination completes while keeping sibling abort prompt', async () => {
    const root = tempDir('orca-agy-pps-abort-')
    const fakeHome = join(root, 'home')
    const dataDir = join(root, 'data')
    mkdirSync(fakeHome, { recursive: true })
    mkdirSync(dataDir, { recursive: true })
    const scriptA = join(root, 'slow-agy-a.mjs')
    const scriptB = join(root, 'slow-agy-b.mjs')
    const scriptC = join(root, 'slow-agy-c.mjs')
    for (const file of [scriptA, scriptB, scriptC]) {
      writeFileSync(file, 'process.exit(0)\n')
    }

    const makeBarrierRunner = () => {
      const started = Promise.withResolvers<void>()
      const aborted = Promise.withResolvers<void>()
      const releaseExit = Promise.withResolvers<void>()
      const run = async (spec: { signal?: AbortSignal }) => {
        started.resolve()
        await new Promise<void>((resolveAbort) => {
          if (spec.signal?.aborted) {
            aborted.resolve()
            resolveAbort()
            return
          }
          spec.signal?.addEventListener(
            'abort',
            () => {
              aborted.resolve()
              resolveAbort()
            },
            { once: true }
          )
        })
        await releaseExit.promise
        return { code: null, signal: 'SIGTERM' as const, stdout: '', stderr: '', timedOut: false }
      }
      return { started: started.promise, aborted: aborted.promise, releaseExit, run }
    }

    // 1. Sole caller abort must NOT settle pool.open() until the aborted probe finishes terminating.
    const pool = new AcpSharedServerPool()
    const abortBarrier = makeBarrierRunner()
    const callerAbort = new AbortController()
    let openSettled = false
    const openingAbort = pool
      .open({
        launch: {
          command: process.execPath,
          args: [scriptA, 'acp'],
          cwd: fakeHome,
          env: { HOME: fakeHome, USERPROFILE: fakeHome, PATH: process.env.PATH ?? '' }
        },
        prefixArgs: [scriptA],
        resolveArgs: (input) => resolveAntigravitySharedServerArgs(input, abortBarrier.run),
        signal: callerAbort.signal,
        options: {},
        agent: 'antigravity',
        dataDirectory: dataDir
      })
      .finally(() => {
        openSettled = true
      })
    await abortBarrier.started
    callerAbort.abort(new Error('caller cancelled'))
    await abortBarrier.aborted
    await flushMacrotasks()
    expect(openSettled).toBe(false)
    abortBarrier.releaseExit.resolve()
    await expect(openingAbort).rejects.toThrow()

    // 2. When a sibling waiter still owns the shared probe, aborting caller 1 settles promptly
    //    without aborting the shared probe, and caller 2 still receives the resolved args.
    const siblingStarted = Promise.withResolvers<void>()
    const siblingRelease = Promise.withResolvers<void>()
    let siblingAborted = false
    const siblingRunner = async (spec: { signal?: AbortSignal }) => {
      siblingStarted.resolve()
      spec.signal?.addEventListener('abort', () => {
        siblingAborted = true
      })
      await siblingRelease.promise
      return {
        code: 0,
        signal: null,
        stdout: 'Usage: agy acp [flags]\n  --process-per-session\n',
        stderr: '',
        timedOut: false
      }
    }
    const siblingAbort = new AbortController()
    const sibling2Controller = new AbortController()
    const sibling2Attached = Promise.withResolvers<void>()
    const origAddListener = sibling2Controller.signal.addEventListener.bind(
      sibling2Controller.signal
    )
    vi.spyOn(sibling2Controller.signal, 'addEventListener').mockImplementation(
      (type, listener, options) => {
        if (type === 'abort') {
          sibling2Attached.resolve()
        }
        origAddListener(type, listener, options)
      }
    )
    try {
      const sibling1 = resolveAntigravitySharedServerArgs(
        {
          command: process.execPath,
          prefixArgs: [scriptC],
          args: [scriptC, 'acp'],
          env: { PATH: process.env.PATH ?? '' },
          cwd: fakeHome,
          signal: siblingAbort.signal
        },
        siblingRunner
      )
      await siblingStarted.promise
      const sibling2 = resolveAntigravitySharedServerArgs(
        {
          command: process.execPath,
          prefixArgs: [scriptC],
          args: [scriptC, 'acp'],
          env: { PATH: process.env.PATH ?? '' },
          cwd: fakeHome,
          signal: sibling2Controller.signal
        },
        siblingRunner
      )
      await sibling2Attached.promise
      siblingAbort.abort(new Error('first caller cancelled'))
      await expect(sibling1).rejects.toThrow('first caller cancelled')
      expect(siblingAborted).toBe(false)
      siblingRelease.resolve()
      expect(await sibling2).toEqual([scriptC, 'acp', '--process-per-session'])
    } finally {
      siblingRelease.resolve()
    }

    // 3. Pool closeAll() must NOT resolve until its aborted probe finishes terminating.
    const closeBarrier = makeBarrierRunner()
    const openingClose = pool.open({
      launch: {
        command: process.execPath,
        args: [scriptB, 'acp'],
        cwd: fakeHome,
        env: { HOME: fakeHome, USERPROFILE: fakeHome, PATH: process.env.PATH ?? '' }
      },
      prefixArgs: [scriptB],
      resolveArgs: (input) => resolveAntigravitySharedServerArgs(input, closeBarrier.run),
      options: {},
      agent: 'antigravity',
      dataDirectory: dataDir
    })
    await closeBarrier.started
    let closeAllSettled = false
    const closing = pool.closeAll().finally(() => {
      closeAllSettled = true
    })
    await closeBarrier.aborted
    await flushMacrotasks()
    expect(closeAllSettled).toBe(false)
    closeBarrier.releaseExit.resolve()
    expect(await closing).toBe(true)
    await expect(openingClose).rejects.toThrow()

    // 4. Isolated server cwd lives in a dedicated empty `cwd` subfolder, never $HOME or TMPDIR root.
    const temp = await withSharedServerTempDirectory(
      { command: 'agy', args: ['acp'], cwd: fakeHome, env: { HOME: fakeHome } },
      dataDir,
      'antigravity',
      undefined,
      true
    )
    try {
      const tempRoot = temp.launch.env!.TMPDIR!
      expect(temp.launch.cwd).toBe(join(tempRoot, 'cwd'))
      expect(temp.launch.cwd).not.toBe(fakeHome)
      expect(existsSync(temp.launch.cwd!)).toBe(true)
    } finally {
      await temp.cleanupTemp()
    }
    expect(existsSync(temp.launch.cwd!)).toBe(false)
  })
})
