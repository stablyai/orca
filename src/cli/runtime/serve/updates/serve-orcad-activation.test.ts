import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import {
  currentServeChild,
  requestSupervisedServeStop,
  resetSupervisedServeStop
} from '../supervision/serve-supervised-stop'
import { launchForegroundCandidate, stopServeChildAndWait } from './serve-orcad-candidate-launch'
import { reexecSupervisorIntoSlot } from './serve-orcad-slot-reexec'
import {
  ACTIVE,
  createProfile,
  PREVIOUS,
  PROFILE_MEMBER,
  SNAPSHOT
} from './testing/supervised-orcad-profile-fixture'

describe.skipIf(process.platform === 'win32')('supervised standalone boot selection', () => {
  it('lets a strictly newer manual base tarball outrank the committed slot', async () => {
    const profile = await createProfile({ baseAppVersion: '1.4.301' })
    expect(await profile.select()).toEqual({ kind: 'base', reason: 'newer-base' })
    const equal = await createProfile({ baseAppVersion: '1.4.300' })
    expect(await equal.select()).toMatchObject({ kind: 'active' })
    const logs: string[] = []
    const older = await createProfile({ baseAppVersion: '1.4.290' })
    expect(await older.select(older.conn, (line) => void logs.push(line))).toMatchObject({
      kind: 'active'
    })
    expect(logs).toContainEqual(expect.stringContaining('outranks older base tarball 1.4.290'))
  })

  it.each(['index.js', 'cli-main.js', 'cli-mcp.js'])(
    '%s: rolls back a damaged split CLI to its complete single-file predecessor',
    async (file) => {
      const profile = await createProfile()
      const cli = join(profile.activeDir, 'out', 'cli')
      const cliMainSha256 = createHash('sha256').update('complete').digest('hex')
      await writeFile(
        join(profile.activeDir, 'out', 'package.json'),
        JSON.stringify({
          cliEntrySha256: cliMainSha256,
          cliMainSha256,
          cliMcpSha256: cliMainSha256
        })
      )
      await writeFile(join(cli, 'index.js'), 'complete')
      await writeFile(join(cli, 'cli-main.js'), 'complete')
      await writeFile(join(cli, 'cli-mcp.js'), 'complete')
      const damaged = join(cli, file)
      expect(await profile.select()).toMatchObject({ kind: 'active', slot: { version: ACTIVE } })
      await rm(damaged)
      expect(await profile.select()).toMatchObject({ kind: 'active', slot: { version: PREVIOUS } })
      expect(JSON.parse(await readFile(profile.recordPath, 'utf8')).active).toBe(PREVIOUS)
    }
  )

  it('rolls back to the exact previous slot when the pinned Node is gone and state is unchanged', async () => {
    const profile = await createProfile()
    // The previous slot pins the same runtime, so give the active slot one that no longer exists.
    await writeFile(join(profile.activeDir, '.runtime-node'), `${'b'.repeat(64)}\n`)
    const boot = await profile.select()
    expect(boot).toMatchObject({
      kind: 'active',
      slot: { version: PREVIOUS, appVersion: '1.4.295' }
    })
    const record = JSON.parse(await readFile(profile.recordPath, 'utf8'))
    expect(record).toMatchObject({
      active: PREVIOUS,
      previous: null,
      snapshot: null,
      rolledBackFrom: ACTIVE
    })
    expect(profile.baseHashCommands()).toEqual([])
    // The fence and any journal are gone, so the next boot is an ordinary one.
    expect(await profile.select()).toMatchObject({ kind: 'active', slot: { version: PREVIOUS } })
  })

  it('refuses to start anything when a slot file is missing and state changed since the snapshot', async () => {
    const profile = await createProfile()
    await rm(join(profile.activeDir, 'orcad-server.js'))
    await writeFile(join(profile.userDataPath, PROFILE_MEMBER), '{"state":"written-by-update"}\n')
    const recordBefore = await readFile(profile.recordPath, 'utf8')
    const boot = await profile.select()
    expect(boot).toMatchObject({
      kind: 'blocked',
      code: 'orcad_recovery_changed_state',
      slot: ACTIVE,
      retry: false
    })
    expect(boot.kind === 'blocked' && boot.diagnostic).toContain(ACTIVE)
    expect(boot.kind === 'blocked' && boot.diagnostic).toContain(SNAPSHOT)
    expect(await readFile(profile.recordPath, 'utf8')).toBe(recordBefore)
    await expect(stat(join(profile.snapshotDir, 'state.tar'))).resolves.toBeTruthy()
  })

  it('never treats an unreadable activation record as no active slot', async () => {
    const profile = await createProfile()
    await writeFile(profile.recordPath, '{"schemaVersion":2,"active":"0.1.0+cccccccccccc"}')
    expect(await profile.select()).toMatchObject({
      kind: 'blocked',
      code: 'orcad_boot_record_unreadable'
    })
  })

  it('rolls back to the base tarball only against its recorded identity', async () => {
    const baseHash = createHash('sha256').update('// base launcher\n').digest('hex').slice(0, 16)
    const legacy = await createProfile()
    await rm(join(legacy.activeDir, 'daemon-entry.js'))
    await legacy.writeRecord({ previous: null })
    expect(await legacy.select()).toMatchObject({
      kind: 'blocked',
      code: 'orcad_boot_rollback_no_safe_predecessor',
      slot: ACTIVE
    })

    const replaced = await createProfile()
    await rm(join(replaced.activeDir, 'daemon-entry.js'))
    await replaced.writeRecord({
      previous: null,
      previousBase: { orcadVersion: '0.1.0+111111111111', buildHash: '0'.repeat(16) }
    })
    expect(await replaced.select()).toMatchObject({
      kind: 'blocked',
      code: 'orcad_boot_rollback_no_safe_predecessor'
    })

    const exact = await createProfile()
    await rm(join(exact.activeDir, 'daemon-entry.js'))
    await exact.writeRecord({
      previous: null,
      previousBase: { orcadVersion: '0.1.0+111111111111', buildHash: baseHash }
    })
    expect(await exact.select()).toEqual({ kind: 'base', reason: 'rolled-back' })
    // Proves the recorder sees the hash when a rollback to the base genuinely needs it.
    expect(exact.baseHashCommands()).toHaveLength(1)
    expect(JSON.parse(await readFile(exact.recordPath, 'utf8'))).toMatchObject({
      active: null,
      rolledBackFrom: ACTIVE
    })
    expect(await exact.select()).toEqual({ kind: 'base', reason: 'no-active-slot' })
  })

  it('does not roll back to a base tarball that can no longer run', async () => {
    const baseHash = createHash('sha256').update('// base launcher\n').digest('hex').slice(0, 16)
    for (const lost of ['orcad/orcad-server.js', 'orcad/daemon-entry.js', 'runtimes', 'dir']) {
      const profile = await createProfile()
      await rm(join(profile.activeDir, 'daemon-entry.js'))
      await profile.writeRecord({
        previous: null,
        previousBase: { orcadVersion: '0.1.0+111111111111', buildHash: baseHash }
      })
      // Launcher and VERSION still match the recorded identity.
      const path = join(profile.appRoot, lost === 'dir' ? 'orcad/orcad-server.js' : lost)
      await rm(path, { recursive: true })
      if (lost === 'dir') {
        await mkdir(path)
      }
      const recordBefore = await readFile(profile.recordPath, 'utf8')
      expect(await profile.select(), lost).toMatchObject({
        kind: 'blocked',
        code: 'orcad_boot_rollback_no_safe_predecessor',
        slot: ACTIVE
      })
      expect(await readFile(profile.recordPath, 'utf8')).toBe(recordBefore)
      await expect(stat(join(profile.snapshotDir, 'state.tar'))).resolves.toBeTruthy()
    }
  })

  it('refuses a damaged activation record instead of reading it as nothing active', async () => {
    const v1 = (active: string): string =>
      `{"schemaVersion":1,${active}"previous":"${PREVIOUS}","activatedAt":null,"snapshot":null}`
    const damage = ['', '  \n', v1(''), v1('"active":7,'), v1('"active":"",'), v1('"active":" ",')]
    for (const damaged of damage) {
      const profile = await createProfile()
      await writeFile(profile.recordPath, damaged)
      const boot = await profile.select()
      expect(boot, JSON.stringify(damaged)).toMatchObject({
        kind: 'blocked',
        code: 'orcad_boot_record_unreadable',
        retry: false
      })
      expect(boot.kind === 'blocked' && boot.diagnostic).toContain(profile.recordPath)
      expect(await readFile(profile.recordPath, 'utf8')).toBe(damaged)
      await expect(stat(join(profile.snapshotDir, 'state.tar'))).resolves.toBeTruthy()
    }
    // An interrupted update's recovery must not commit over a damaged record.
    const interrupted = await createProfile()
    await writeFile(interrupted.recordPath, v1('"active":7,'))
    const journal = join(interrupted.userDataPath, '.orca-remote', '.orcad-activation-transaction')
    await mkdir(journal, { recursive: true })
    await writeFile(join(journal, 'transaction.json'), '{"operation":"activate"}')
    expect(await interrupted.select()).toMatchObject({ code: 'orcad_boot_record_unreadable' })
    expect(await readFile(interrupted.recordPath, 'utf8')).toBe(v1('"active":7,'))

    const absent = await createProfile()
    await rm(absent.recordPath)
    expect(await absent.select()).toEqual({ kind: 'base', reason: 'no-active-slot' })
    const inactive = await createProfile()
    await writeFile(inactive.recordPath, v1('"active":null,'))
    expect(await inactive.select()).toEqual({ kind: 'base', reason: 'no-active-slot' })
  })

  it('does not roll back while another process owns the profile', async () => {
    const profile = await createProfile()
    await rm(join(profile.activeDir, 'orcad-server.js'))
    await writeFile(join(profile.userDataPath, 'orcad.lock'), JSON.stringify({ pid: process.pid }))
    const recordBefore = await readFile(profile.recordPath, 'utf8')
    expect(await profile.select()).toMatchObject({
      kind: 'blocked',
      code: 'orcad_initial_runtime_live',
      retry: true
    })
    expect(await readFile(profile.recordPath, 'utf8')).toBe(recordBefore)
  })

  it('blocks instead of booting the base tarball when re-exec into the slot fails', async () => {
    const profile = await createProfile()
    const boot = await profile.select()
    if (boot.kind !== 'active') {
      throw new Error('expected the active slot')
    }
    const cliEntry = join(boot.slot.slotDir, 'out', 'cli', 'index.js')
    expect(
      reexecSupervisorIntoSlot({
        slot: boot.slot,
        baseAppRoot: profile.appRoot,
        argv: ['node', cliEntry, 'serve'],
        execve: () => {
          throw new Error('must not re-exec from inside the slot')
        }
      })
    ).toEqual({ kind: 'in-slot' })
    const calls: string[][] = []
    expect(
      reexecSupervisorIntoSlot({
        slot: boot.slot,
        baseAppRoot: profile.appRoot,
        argv: ['node', '/base/out/cli/index.js', 'serve', '--supervise'],
        env: {},
        execve: (file, args) => void calls.push([file, ...args])
      })
    ).toEqual({ kind: 'reexeced' })
    expect(calls).toEqual([
      [boot.slot.runtime, boot.slot.runtime, cliEntry, 'serve', '--supervise']
    ])
    expect(
      reexecSupervisorIntoSlot({
        slot: boot.slot,
        baseAppRoot: profile.appRoot,
        argv: ['node', '/base/out/cli/index.js', 'serve'],
        execve: () => {
          throw new Error('ENOEXEC')
        }
      })
    ).toMatchObject({ kind: 'blocked', code: 'orcad_boot_reexec_failed', slot: ACTIVE })
  })
})

const CUTOVER = '0b6f1c57-51b3-4b7e-8f0e-3f1c2d9a7e55'
const EXPECTED = { buildHash: 'feedfacefeedface', fullVersion: ACTIVE }

/** A real child speaking the supervisor protocol; `behavior` runs in it with `send` and the cutover id. */
function candidateSpec(behavior: string): ProcessSpec {
  const health = {
    buildHash: EXPECTED.buildHash,
    buildVersion: ACTIVE,
    terminalDaemon: {
      state: 'live',
      ownsFreshSessions: true,
      selfTest: { ok: true, coverage: 'pty-spawn', verdict: 'healthy', durationMs: 1 }
    }
  }
  const script = `
    const txn = ${JSON.stringify(CUTOVER)};
    const send = (body) => process.send({ type: 'orca:serve-supervisor', txn, ...body });
    const bound = (extra = {}) => send({ kind: 'bound', bound: {
      pid: process.pid, runtimeId: 'candidate', boundEndpoint: 'ws://127.0.0.1:1',
      health: ${JSON.stringify(health)}, ...extra } });
    const on = (kind, run) => process.on('message', (m) => m.txn === txn && m.kind === kind && run());
    process.on('disconnect', () => process.exit(0));
    setInterval(() => {}, 1000);
    ${behavior}
  `
  return {
    program: process.execPath,
    args: ['-e', script],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc']
  }
}

function launchCandidate(
  behavior: string,
  overrides: Partial<Parameters<typeof launchForegroundCandidate>[0]> = {}
) {
  const notes: string[] = []
  let child: ChildProcess | undefined
  const result = launchForegroundCandidate({
    spec: candidateSpec(behavior),
    transactionId: CUTOVER,
    spawnChild: (spec) => {
      child = spawn(spec.program, spec.args ?? [], { stdio: spec.stdio })
      child.on('message', (message: { note?: string }) => message.note && notes.push(message.note))
      return child
    },
    expected: EXPECTED,
    timeoutMs: 5_000,
    commit: async () => {},
    ...overrides
  })
  return { result, notes, child: () => child! }
}

/** Lets a test child outlive SIGTERM briefly, so a message wrongly sent after a stop is still seen. */
const LINGER = `process.on('SIGTERM', () => { send({ note: 'stopping' }); setTimeout(() => process.exit(0), 400); });`

const exitedChild = (child: ChildProcess): boolean =>
  child.exitCode !== null || child.signalCode !== null

describe.skipIf(process.platform === 'win32')('foreground update candidate', () => {
  afterEach(() => resetSupervisedServeStop())

  it('arms after the pre-arm step and tells the candidate to serve only after the durable commit', async () => {
    const preArm = Promise.withResolvers<void>()
    const durable = Promise.withResolvers<void>()
    const reached: string[] = []
    const launch = launchCandidate(
      `process.on('message', (m) => m.ping && send({ note: 'pong' }));
       on('arm', () => { send({ note: 'armed' }); bound(); });
       on('commit', () => send({ note: 'serving' }));`,
      {
        beforeArm: async () => {
          reached.push('pre-arm')
          await preArm.promise
        },
        commit: async (bound) => {
          reached.push(bound.pid === launch.child().pid ? 'commit for this child' : 'commit')
          await durable.promise
        }
      }
    )
    // The child answers messages in order, so a pong proves what it had been sent before the ping.
    const pingPong = async (expected: string[]): Promise<void> => {
      launch.child().send({ ping: true })
      await vi.waitFor(() => expect(launch.notes).toEqual(expected))
    }
    await vi.waitFor(() => expect(reached).toEqual(['pre-arm']))
    await pingPong(['pong'])
    preArm.resolve()
    await vi.waitFor(() => expect(reached).toEqual(['pre-arm', 'commit for this child']))
    // Healthy and bound, but the supervisor's commit is not durable yet.
    await pingPong(['pong', 'armed', 'pong'])
    durable.resolve()
    const result = await launch.result
    expect(result.outcome).toBe('activated')
    await vi.waitFor(() => expect(launch.notes).toEqual(['pong', 'armed', 'pong', 'serving']))
    if (result.outcome === 'activated') {
      expect(result.handoff.observedExit()).toBeNull()
      expect(currentServeChild()?.pid).toBe(result.child.pid)
      result.handoff.release()
      await stopServeChildAndWait(result.child)
    }
  })

  it('rejects an unhealthy candidate, stops it, and never commits', async () => {
    const commit = vi.fn(async () => {})
    const launch = launchCandidate(
      `on('arm', () => bound({ health: { buildHash: ${JSON.stringify(EXPECTED.buildHash)},
         terminalDaemon: { state: 'absent' } } }));`,
      { commit }
    )
    expect(await launch.result).toMatchObject({ outcome: 'rejected' })
    expect(commit).not.toHaveBeenCalled()
    expect(exitedChild(launch.child())).toBe(true)
    expect(currentServeChild()).toBeNull()
  })

  it('ignores a report for another process or another cutover', async () => {
    const commit = vi.fn(async () => {})
    const launch = launchCandidate(
      `on('arm', () => { bound({ pid: process.pid + 1 });
         process.send({ type: 'orca:serve-supervisor', txn: 'another-cutover', kind: 'bound',
           bound: { pid: process.pid, runtimeId: 'x', boundEndpoint: 'ws://x', health: {} } }); });`,
      { commit, timeoutMs: 400 }
    )
    const result = await launch.result
    expect(result).toMatchObject({ outcome: 'rejected' })
    expect(result.outcome === 'rejected' && result.reason).toContain('did not report')
    expect(commit).not.toHaveBeenCalled()
    expect(exitedChild(launch.child())).toBe(true)
  })

  it('hands an unfinished commit back when the candidate dies during it', async () => {
    const durable = Promise.withResolvers<void>()
    const launch = launchCandidate(`on('arm', () => bound());`, {
      commit: () => {
        launch.child().kill('SIGKILL')
        return durable.promise
      }
    })
    const result = await launch.result
    // The launcher is not held by the commit step; the caller learns its fate from the journal.
    expect(result.outcome).toBe('commit-pending')
    expect(exitedChild(launch.child())).toBe(true)
    expect(currentServeChild()).toBeNull()
    durable.resolve()
    await expect(result.outcome === 'commit-pending' && result.committed).resolves.toBeUndefined()
  })

  it('stops an undecided candidate when the supervisor is asked to stop', async () => {
    const commit = vi.fn(async () => {})
    const launch = launchCandidate(`on('arm', () => send({ note: 'armed' }));`, { commit })
    await vi.waitFor(() => expect(launch.notes).toEqual(['armed']))
    requestSupervisedServeStop()
    expect(await launch.result).toEqual({ outcome: 'interrupted' })
    expect(commit).not.toHaveBeenCalled()
    expect(exitedChild(launch.child())).toBe(true)
  })

  it('stops the candidate during a held commit and never tells it to serve', async () => {
    const durable = Promise.withResolvers<void>()
    const reached = Promise.withResolvers<void>()
    const launch = launchCandidate(
      `${LINGER} on('arm', () => bound()); on('commit', () => send({ note: 'serving' }));`,
      {
        commit: async () => {
          reached.resolve()
          await durable.promise
        }
      }
    )
    await reached.promise
    requestSupervisedServeStop()
    await vi.waitFor(() => expect(launch.notes).toEqual(['stopping']))
    // The stop does not wait for the held commit step, and the child is never told to serve.
    const result = await launch.result
    expect(result.outcome).toBe('commit-pending')
    expect(exitedChild(launch.child())).toBe(true)
    expect(launch.notes).toEqual(['stopping'])
    durable.resolve()
  })
})
