import { createHash } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { acquireProfileStateRuntimeAdmission } from '../../../../main/persistence/profile-state/access/profile-state-access'
import type { OrcadHostTransport } from '../../../../main/managed-server/install/orcad-host-transport'
import type * as UpdateRuntime from '../../../../main/managed-server/orcad-serve-update-runtime'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../../../shared/app-lifecycle/launch/single-instance-exit-code'
import {
  requestSupervisedServeStop,
  resetSupervisedServeStop
} from '../supervision/serve-supervised-stop'
import { executeSupervisedOrcadCutover } from './serve-orcad-activation'
import { stopServeChildAndWait } from './serve-orcad-candidate-launch'
import type { ServeChildExit } from './serve-orcad-pending-intent'
import {
  ACTIVE,
  alive,
  CANDIDATE,
  children,
  createCandidateProfile,
  HOST,
  PROFILE_MEMBER,
  recordingTransport,
  STRANDED_SERVER
} from './testing/supervised-orcad-profile-fixture'

/** Holds the candidate's identity after it was read from the live process, as a slow host would. */
const identityRead = vi.hoisted(() => ({
  hold: Promise.resolve(),
  done: (): void => {}
}))
vi.mock('../../../../main/managed-server/orcad-serve-update-runtime', async (original) => {
  const real = await original<typeof UpdateRuntime>()
  return {
    ...real,
    readOrcadCandidateProcess: async (pid: number) => {
      const identity = await real.readOrcadCandidateProcess(pid)
      identityRead.done()
      await identityRead.hold
      return identity
    }
  }
})

const BUILD_HASH = 'feedfacefeedface'
const INCUMBENT_PID = 2 ** 22 + 4242
/** Every host command of a settlement runs under the fence; one after it is work the supervisor waits on. */
const FENCED_COMMAND = '.orca-fence-owner'
const CLEAN_EXIT: ServeChildExit = { pid: INCUMBENT_PID, code: 0, signal: null }

/** A real server stand-in: takes the profile only when armed, reports health, records what the record said when told to serve, and like a real candidate leaves its lock behind unless it committed. */
const FAKE_SERVER = `
const fs = require('node:fs'); const { join } = require('node:path');
const txn = process.env.ORCA_SERVE_CANDIDATE_TXN, root = process.env.ORCA_USER_DATA;
const mode = process.env.FAKE_CANDIDATE, lock = join(root, 'orcad.lock');
const send = (body) => process.send({ type: 'orca:serve-supervisor', txn, ...body });
let committed = false;
const leave = () => { if (committed) { try { fs.rmSync(lock) } catch {} } process.exit(0) };
process.on('disconnect', leave); process.on('SIGTERM', leave);
setInterval(() => {}, 1000);
const whenUnstalled = (run) => { const armed = join(root, 'candidate-armed'); fs.writeFileSync(armed, '');
  const poll = setInterval(() => { if (!fs.existsSync(armed)) { clearInterval(poll); run() } }, 20) };
// Like a real candidate, it is admitted to the profile only once the supervisor's reservation has ended.
const whenAdmitted = (run) => { const reserved = join(fs.realpathSync(root), '.profile-state-access', 'maintenance');
  const until = Date.now() + 5000; const poll = setInterval(() => {
    if (!fs.existsSync(reserved) || fs.readdirSync(reserved).length === 0) { clearInterval(poll); run() }
    else if (Date.now() > until) process.exit(9) }, 20) };
process.on('message', (m) => {
  if (m.txn !== txn) return;
  if (m.kind === 'arm' && mode === 'stalls-before-lock' && !m.unstalled) return whenUnstalled(() => process.emit('message', { ...m, unstalled: true }));
  if (m.kind === 'arm') {
    if (mode === 'loses-profile') process.exit(1);
    const journal = JSON.parse(fs.readFileSync(join(root, '.orca-remote', '.orcad-activation-transaction', 'transaction.json'), 'utf8'));
    fs.writeFileSync(lock, JSON.stringify({ ...journal.candidateProcess, identity: 'tester', version: '${CANDIDATE}',
      acquiredAt: '2026-12-01T00:00:00.000Z', nonce: 'candidate-lock' }));
    if (!m.admitted) return whenAdmitted(() => process.emit('message', { ...m, unstalled: true, admitted: true }));
    if (mode === 'changes-state' || mode === 'loses-snapshot') fs.writeFileSync(join(root, 'orca-data.json'), '{"state":"candidate"}\\n');
    if (mode === 'loses-snapshot') { const snaps = join(root, '.orca-remote', 'orcad-state-snapshots');
      for (const dir of fs.readdirSync(snaps)) fs.rmSync(join(snaps, dir, 'state.tar'), { force: true }); }
    if (mode === 'never-binds') return;
    if (mode === 'crashes-before-bound') { fs.rmSync(lock); process.exit(7); }
    const daemon = mode === 'healthy' || mode === 'stalls-before-lock' ? 'live' : 'absent';
    send({ kind: 'bound', bound: { pid: process.pid, runtimeId: 'candidate', boundEndpoint: 'ws://127.0.0.1:1',
      health: { buildHash: '${BUILD_HASH}', buildVersion: '${CANDIDATE}', terminalDaemon: { state: daemon,
        ownsFreshSessions: true, selfTest: { ok: true, coverage: 'pty-spawn', verdict: 'healthy', durationMs: 1 } } } } });
  }
  if (m.kind === 'commit') committed = true;
  if (m.kind === 'commit') fs.copyFileSync(join(root, '.orca-remote', 'orcad-active.json'), join(root, 'record-when-serving'));
});
`
/** Like the real launcher: loads the server entry only while it matches the digest built into the launcher. */
const FAKE_LAUNCHER = `
const { createHash } = require('node:crypto'); const { readFileSync } = require('node:fs');
const server = require('node:path').join(__dirname, 'orcad-server.js');
if (createHash('sha256').update(readFileSync(server)).digest('hex') !== '${createHash('sha256').update(FAKE_SERVER).digest('hex')}') process.exit(78);
require(server);
`
afterEach(() => resetSupervisedServeStop())

async function createCutoverProfile(
  options: {
    fromBase?: boolean
    from?: string
    baseAppVersion?: string
    candidateAppVersion?: string
  } = {}
) {
  const profile = await createCandidateProfile()
  const { paths } = profile
  if (options.baseAppVersion) {
    await writeFile(
      join(profile.appRoot, 'VERSION'),
      `orca ${options.baseAppVersion}\norcad 0.1.0+111111111111\nnode 22.14.0\ntarget linux-x64-glibc\n`
    )
  }
  await writeFile(join(profile.candidateDir, 'orcad-server.js'), FAKE_SERVER)
  await writeFile(join(profile.candidateDir, 'orcad.js'), FAKE_LAUNCHER)
  if (options.fromBase) {
    await profile.writeRecord({ active: null, previous: null, activatedAt: null, snapshot: null })
  }
  const writeIntent = (incumbentPid = INCUMBENT_PID): Promise<void> =>
    writeFile(
      paths.intent,
      JSON.stringify({
        schemaVersion: 1,
        candidateVersion: CANDIDATE,
        candidateAppVersion: options.candidateAppVersion ?? '1.4.301',
        buildHash: BUILD_HASH,
        fromVersion:
          options.from ?? (options.fromBase ? (options.baseAppVersion ?? '1.4.290') : '1.4.300'),
        requestedAt: '2026-12-01T00:00:00.000Z',
        incumbentPid
      })
    )
  await writeIntent()
  let candidate: ChildProcess | undefined
  const cutover = (
    mode: string,
    overrides: { exit?: ServeChildExit; conn?: OrcadHostTransport } = {}
  ) =>
    executeSupervisedOrcadCutover({
      appRoot: profile.appRoot,
      userDataPath: profile.userDataPath,
      args: { supervise: true },
      baseEnv: { ...process.env, FAKE_CANDIDATE: mode },
      exit: overrides.exit ?? CLEAN_EXIT,
      conn: overrides.conn ?? profile.conn,
      host: HOST,
      spawnChild: (spec: ProcessSpec) => {
        candidate = spawn(spec.program, spec.args ?? [], {
          cwd: spec.cwd,
          env: spec.env,
          stdio: ['ignore', 'ignore', 'inherit', 'ipc']
        })
        children.push(candidate)
        return candidate
      },
      readinessTimeoutMs: 20_000,
      log: () => {}
    })
  return { ...profile, writeIntent, cutover, candidate: () => candidate }
}

describe.skipIf(process.platform === 'win32')('supervised server cutover', () => {
  it('commits a first cutover with the base identity before the candidate serves, and collects nothing', async () => {
    const profile = await createCutoverProfile({ fromBase: true })
    const result = await profile.cutover('healthy')
    expect(result).toMatchObject({
      kind: 'activated',
      maintenance: { settled: 'activated', candidateVersion: CANDIDATE }
    })
    const committed = await profile.record()
    expect(committed).toMatchObject({
      active: CANDIDATE,
      previous: null,
      activeAppVersion: '1.4.301',
      previousBase: { orcadVersion: '0.1.0+111111111111' }
    })
    // The candidate is told to serve only once the record names it.
    await vi.waitFor(() =>
      expect(existsSync(join(profile.userDataPath, 'record-when-serving'))).toBe(true)
    )
    expect(
      JSON.parse(await readFile(join(profile.userDataPath, 'record-when-serving'), 'utf8')).active
    ).toBe(CANDIDATE)
    expect(existsSync(profile.paths.fence)).toBe(false)
    expect(existsSync(profile.paths.intent)).toBe(false)
    // Slots no record pins any more are left for the serving generation to retire.
    expect(existsSync(profile.activeDir) && existsSync(profile.previousDir)).toBe(true)
    expect(profile.commands.at(-1)).toContain(FENCED_COMMAND)
    if (result.kind !== 'activated' || !result.running) {
      throw new Error('expected a running candidate')
    }
    expect(result.running.handoff.observedExit()).toBeNull()
    result.running.handoff.release()
    await stopServeChildAndWait(result.running.child)

    // The recorded base identity is what lets a later boot leave a broken slot for the base build.
    await rm(join(profile.candidateDir, 'daemon-entry.js'))
    expect(await profile.select()).toEqual({ kind: 'base', reason: 'rolled-back' })
  })

  it('rolls an unhealthy candidate back, reports the failure for its version, and collects nothing', async () => {
    const profile = await createCutoverProfile()
    const before = await profile.record()
    const result = await profile.cutover('unhealthy')
    expect(result).toEqual({
      kind: 'rolled-back',
      maintenance: {
        transactionId: expect.any(String),
        settled: 'rolled-back',
        candidateVersion: CANDIDATE
      }
    })
    expect(await profile.record()).toEqual(before)
    expect(await profile.notice()).toMatchObject({
      failurePhase: 'install',
      targetVersion: '1.4.301',
      message: expect.stringContaining('rolled back to 1.4.300')
    })
    expect(existsSync(join(profile.userDataPath, 'record-when-serving'))).toBe(false)
    expect(profile.candidate()?.exitCode).toBe(0)
    expect(existsSync(profile.paths.fence)).toBe(false)
    expect(existsSync(profile.candidateDir)).toBe(true)
    expect(profile.commands.at(-1)).toContain(FENCED_COMMAND)
    expect(await profile.select()).toMatchObject({ kind: 'active', slot: { version: ACTIVE } })
  })

  it('never lets a candidate whose server entry no longer matches its launcher take the profile', async () => {
    const profile = await createCutoverProfile()
    const before = await profile.record()
    // A replaced server entry that still runs and would report the requested build.
    await writeFile(join(profile.candidateDir, 'orcad-server.js'), `${FAKE_SERVER}\n// replaced\n`)

    expect(await profile.cutover('healthy')).toMatchObject({ kind: 'rolled-back' })

    expect(await profile.record()).toEqual(before)
    expect(existsSync(join(profile.userDataPath, 'record-when-serving'))).toBe(false)
    expect(existsSync(profile.paths.lock)).toBe(false)
  })

  it('puts the snapshot back over what a rejected candidate wrote while it was starting', async () => {
    const profile = await createCutoverProfile()
    const before = await profile.record()
    expect(await profile.cutover('changes-state')).toMatchObject({ kind: 'rolled-back' })
    expect(await readFile(join(profile.userDataPath, PROFILE_MEMBER), 'utf8')).toContain(
      'before-update'
    )
    expect(await profile.record()).toEqual(before)
    expect(existsSync(profile.paths.fence)).toBe(false)
  })

  it('keeps fence, journal and snapshot when the state a rejected candidate changed cannot be restored', async () => {
    const profile = await createCutoverProfile()
    const before = await profile.record()
    const result = await profile.cutover('loses-snapshot')
    const journal = JSON.parse(await readFile(profile.paths.journal, 'utf8'))
    expect(result).toMatchObject({ kind: 'fenced' })
    const reason = result.kind === 'fenced' ? result.reason : ''
    expect(reason).toContain(`candidate slot ${CANDIDATE} is stopped`)
    expect(reason).toContain(`snapshot ${journal.snapshot.dirName} are retained`)
    expect(await profile.record()).toEqual(before)
    expect(await profile.notice()).toMatchObject({ targetVersion: '1.4.301' })
    // The same refusal on every later start: nothing boots against the changed state.
    expect(await profile.select()).toMatchObject({ kind: 'blocked', retry: false })
    expect(await readFile(join(profile.userDataPath, PROFILE_MEMBER), 'utf8')).toContain(
      'candidate'
    )
  })

  it('boots the committed slot when the candidate dies while its commit is being written', async () => {
    const profile = await createCutoverProfile()
    const reached = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const conn = recordingTransport([], undefined, (command) => {
      if (profile.candidate() && command.includes('orcad-active.json')) {
        reached.resolve()
        return resume.promise
      }
      return undefined
    })
    const pending = profile.cutover('healthy', { conn })
    // The record write is held: the candidate is healthy, bound and waiting for its commit.
    await reached.promise
    const child = profile.candidate()!
    const gone = new Promise((resolve) => child.once('exit', resolve))
    child.kill('SIGKILL')
    await gone
    resume.resolve()
    expect(await pending).toMatchObject({ kind: 'activated', running: null })
    expect(await profile.record()).toMatchObject({ active: CANDIDATE, previous: ACTIVE })
    expect(existsSync(profile.paths.fence)).toBe(false)
    expect(await profile.select()).toMatchObject({ kind: 'active', slot: { version: CANDIDATE } })
  })

  it('leaves a failed or unanswered record write to the journal, which finishes the commit', async () => {
    for (const failure of [true, 'after'] as const) {
      const profile = await createCutoverProfile()
      const conn = recordingTransport([], (command) =>
        profile.candidate() && command.includes('orcad-active.json') && command.includes('printf')
          ? failure
          : false
      )
      expect(await profile.cutover('healthy', { conn })).toMatchObject({ kind: 'unresolved' })
      // Never told to serve, and stopped: the journal alone says which slot owns the profile.
      expect(existsSync(join(profile.userDataPath, 'record-when-serving'))).toBe(false)
      await vi.waitFor(() => expect(profile.candidate()?.exitCode).not.toBeNull())
      expect(existsSync(profile.paths.journal)).toBe(true)
      expect(await profile.select()).toMatchObject({ kind: 'active', slot: { version: CANDIDATE } })
      expect(await profile.record()).toMatchObject({ active: CANDIDATE, previous: ACTIVE })
      expect(existsSync(profile.paths.fence)).toBe(false)
    }
  })

  it('rolls back a candidate that crashes before it reports', async () => {
    const profile = await createCutoverProfile()
    const before = await profile.record()
    expect(await profile.cutover('crashes-before-bound')).toMatchObject({ kind: 'rolled-back' })
    expect(await profile.record()).toEqual(before)
    expect(await profile.notice()).toMatchObject({
      targetVersion: '1.4.301',
      message: expect.stringContaining('exited first')
    })
    expect(existsSync(profile.paths.fence)).toBe(false)
  })

  it('admits no other server to the profile between the snapshot and the candidate taking it', async () => {
    const profile = await createCutoverProfile()
    const admit = (): string => {
      try {
        acquireProfileStateRuntimeAdmission(profile.userDataPath).release()
        return 'admitted'
      } catch {
        return 'refused'
      }
    }
    const duringSnapshot: string[] = []
    const conn = recordingTransport([], undefined, (command) => {
      if (command.includes('state.tar') || command.includes('snapshot-captured')) {
        duringSnapshot.push(admit())
      }
      return undefined
    })
    // Armed, the candidate stalls before taking the lock: the profile must stay closed for as long as it does.
    const armed = join(profile.userDataPath, 'candidate-armed')
    const pending = profile.cutover('stalls-before-lock', { conn })
    await vi.waitFor(() => expect(existsSync(armed)).toBe(true), { timeout: 15_000 })
    expect(admit()).toBe('refused')
    await rm(armed)
    expect(await pending).toMatchObject({ kind: 'activated' })
    expect(duringSnapshot.length).toBeGreaterThan(0)
    expect(new Set(duringSnapshot)).toEqual(new Set(['refused']))
    await vi.waitFor(() => expect(admit()).toBe('admitted'))
  })

  it('rolls back without touching state when another server already holds the profile', async () => {
    const profile = await createCutoverProfile()
    const before = await profile.record()
    const second = acquireProfileStateRuntimeAdmission(profile.userDataPath)
    try {
      writeFileSync(join(profile.userDataPath, PROFILE_MEMBER), '{"state":"second-owner"}\n')
      expect(await profile.cutover('healthy')).toMatchObject({ kind: 'rolled-back' })
      expect(profile.candidate()).toBeUndefined()
      expect(await readFile(join(profile.userDataPath, PROFILE_MEMBER), 'utf8')).toContain(
        'second-owner'
      )
      expect(await profile.record()).toEqual(before)
      expect(existsSync(profile.paths.fence)).toBe(false)
    } finally {
      second.release()
    }
  })

  it('does not restore over another server that took the profile lock the candidate lost', async () => {
    const profile = await createCutoverProfile()
    // Slot files left by an older launch agree on a dead pid; they prove nothing about who holds the profile now.
    const dead = 2 ** 22 + 77
    writeFileSync(join(profile.candidateDir, '.orcad-pid'), `${dead}\n`)
    writeFileSync(
      join(profile.candidateDir, '.orcad-readiness'),
      `${JSON.stringify({ type: 'orca_server_ready', health: { pid: dead } })}\n`
    )
    let second: ChildProcess | undefined
    const conn = recordingTransport([], undefined, async (command) => {
      if (!second && command.includes('snapshot-captured')) {
        second = spawn(process.execPath, ['-e', STRANDED_SERVER, profile.paths.lock], {
          stdio: 'ignore'
        })
        children.push(second)
        await vi.waitFor(() => expect(existsSync(profile.paths.lock)).toBe(true))
        writeFileSync(join(profile.userDataPath, PROFILE_MEMBER), '{"state":"second-owner"}\n')
      }
    })
    expect(await profile.cutover('loses-profile', { conn })).toMatchObject({ kind: 'fenced' })
    expect(await readFile(join(profile.userDataPath, PROFILE_MEMBER), 'utf8')).toContain(
      'second-owner'
    )
    expect(alive(second!.pid!)).toBe(true)
    expect(existsSync(profile.paths.journal)).toBe(true)

    // That server serving on and then stopping changes nothing: its writes are never replaced at a later start.
    const exited = new Promise((resolve) => second!.once('exit', resolve))
    second!.kill('SIGTERM')
    await exited
    await rm(profile.paths.lock, { force: true })
    expect(await profile.select()).toMatchObject({ kind: 'blocked', retry: false })
    expect(await readFile(join(profile.userDataPath, PROFILE_MEMBER), 'utf8')).toContain(
      'second-owner'
    )
  })

  it('settles an operator stop during the cutover without leaving a journal behind', async () => {
    const profile = await createCutoverProfile()
    const before = await profile.record()
    const pending = profile.cutover('never-binds')
    // Armed and holding the profile, but it never reports: only the stop can end this cutover.
    await vi.waitFor(() => expect(existsSync(profile.paths.lock)).toBe(true), { timeout: 15_000 })
    requestSupervisedServeStop()
    expect(await pending).toEqual({ kind: 'interrupted' })
    expect(await profile.record()).toEqual(before)
    expect(existsSync(profile.paths.fence)).toBe(false)
    expect(await profile.notice()).toMatchObject({ targetVersion: '1.4.301' })
  })

  it('settles nothing until a stopped candidate is journaled, so no late write outlives the fence', async () => {
    const profile = await createCutoverProfile()
    const read = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    identityRead.done = read.resolve
    identityRead.hold = release.promise
    try {
      const pending = profile.cutover('healthy')
      await read.promise
      const settledFrom = profile.commands.length
      requestSupervisedServeStop()
      // Only once the candidate is gone can settlement begin; it must then still wait for the identity write.
      const candidate = profile.candidate()!
      if (candidate.exitCode === null && candidate.signalCode === null) {
        await new Promise((resolve) => candidate.once('exit', resolve))
      }
      await expect(
        vi.waitFor(() => expect(profile.commands.length).toBeGreaterThan(settledFrom), {
          timeout: 1_500
        })
      ).rejects.toThrow()
      release.resolve()
      expect(await pending).toEqual({ kind: 'interrupted' })
      expect(existsSync(profile.paths.journal)).toBe(false)
      expect(existsSync(profile.paths.fence)).toBe(false)
    } finally {
      release.resolve()
      identityRead.hold = Promise.resolve()
    }
  })

  it('refuses an update asked for by a build the profile does not record as serving', async () => {
    const profile = await createCutoverProfile({ from: '1.4.305' })
    const before = await profile.record()
    expect(await profile.cutover('healthy')).toEqual({ kind: 'rolled-back', maintenance: null })
    expect(profile.candidate()).toBeUndefined()
    expect(await profile.record()).toEqual(before)
    expect(existsSync(profile.paths.fence)).toBe(false)
    expect(await profile.notice()).toMatchObject({
      targetVersion: '1.4.301',
      message: expect.stringContaining('1.4.305 asked for the update')
    })
  })

  it('activates from a newer manual base tarball over an older record and records it as previousBase', async () => {
    const profile = await createCutoverProfile({
      baseAppVersion: '1.4.305',
      from: '1.4.305',
      candidateAppVersion: '1.4.306'
    })
    const result = await profile.cutover('healthy')
    expect(result).toMatchObject({
      kind: 'activated',
      running: { child: { pid: expect.any(Number) } }
    })
    const after = await profile.record()
    expect(after).toMatchObject({
      active: CANDIDATE,
      activeAppVersion: '1.4.306',
      previous: null,
      previousBase: { orcadVersion: '0.1.0+111111111111', buildHash: expect.any(String) },
      snapshot: { readableByVersion: null }
    })
    expect(after.previousAppVersion).toBeUndefined()
    expect(existsSync(profile.paths.fence)).toBe(false)
    expect(existsSync(profile.paths.intent)).toBe(false)
    if (result.kind === 'activated' && result.running) {
      await stopServeChildAndWait(result.running.child)
    }
  })

  it('stops before snapshotting when a stop arrives after the intent is claimed', async () => {
    const profile = await createCutoverProfile()
    const before = await profile.record()
    const beforeState = await readFile(join(profile.userDataPath, PROFILE_MEMBER), 'utf8')
    const snapshotsDir = join(profile.userDataPath, '.orca-remote', 'orcad-state-snapshots')
    const snapshotsBefore = await readdir(snapshotsDir)
    const commands: string[] = []
    const observed = recordingTransport(commands, undefined, (command) => {
      if (command.includes('orcad-active.json')) {
        requestSupervisedServeStop()
      }
      return undefined
    })

    expect(await profile.cutover('healthy', { conn: observed })).toEqual({
      kind: 'interrupted'
    })
    expect(profile.candidate()).toBeUndefined()
    expect(await readdir(snapshotsDir)).toEqual(snapshotsBefore)
    expect(existsSync(profile.paths.journal)).toBe(false)
    expect(existsSync(profile.paths.fence)).toBe(false)
    expect(existsSync(profile.paths.intent)).toBe(false)
    expect(await profile.record()).toEqual(before)
    expect(await readFile(join(profile.userDataPath, PROFILE_MEMBER), 'utf8')).toBe(beforeState)
    expect(await profile.notice()).toMatchObject({
      targetVersion: '1.4.301',
      message: expect.stringContaining('stopped before the cutover')
    })
  })

  it('honors an intent only from the exact server that asked and then exited cleanly', async () => {
    const profile = await createCutoverProfile()
    const before = await profile.record()
    // Ended by a signal after asking: the next server must report the failed install.
    expect(
      await profile.cutover('healthy', {
        exit: { pid: INCUMBENT_PID, code: null, signal: 'SIGKILL' }
      })
    ).toEqual({ kind: 'none' })
    expect(await profile.notice()).toMatchObject({
      targetVersion: '1.4.301',
      message: expect.stringContaining('SIGKILL')
    })
    expect(existsSync(profile.paths.intent)).toBe(false)

    // Left by an earlier server that is gone: reported, never executed by a later exit.
    await rm(profile.paths.notice)
    await profile.writeIntent()
    expect(await profile.cutover('healthy', { exit: { pid: 1, code: 0, signal: null } })).toEqual({
      kind: 'none'
    })
    expect(await profile.notice()).toMatchObject({ targetVersion: '1.4.301' })
    expect(existsSync(profile.paths.intent)).toBe(false)

    // Another server that is still alive owns its own request.
    await rm(profile.paths.notice)
    await profile.writeIntent(process.pid)
    for (const exit of [
      { pid: 1, code: 0, signal: null },
      { pid: process.pid, code: SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE, signal: null }
    ]) {
      expect(await profile.cutover('healthy', { exit })).toEqual({ kind: 'none' })
    }
    expect(existsSync(profile.paths.intent)).toBe(true)
    expect(existsSync(profile.paths.notice)).toBe(false)
    expect(profile.candidate()).toBeUndefined()
    expect(await profile.record()).toEqual(before)
  })
})
