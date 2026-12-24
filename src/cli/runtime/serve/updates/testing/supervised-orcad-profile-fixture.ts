/** An isolated standalone-server profile with real slots, a real snapshot and a recording host transport. */
import type { ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect } from 'vitest'
import type { OrcadActivationRecord } from '../../../../../main/managed-server/activation/orcad-activation-record'
import { execOrcadStateMutationOr } from '../../../../../main/managed-server/host-state/orcad-state-mutation-exec'
import {
  captureOrcadStateSnapshotCommand,
  parseOrcadSnapshotCapture
} from '../../../../../main/managed-server/host-state/orcad-state-snapshot'
import type { OrcadHostTransport } from '../../../../../main/managed-server/install/orcad-host-transport'
import { createLocalOrcadHostTransport } from '../../../../../main/managed-server/install/orcad-local-host-transport'
import { orcadRemoteBaseDir } from '../../../../../main/managed-server/install/orcad-remote-windows-node'
import { getRemoteHostPlatform } from '../../../../../main/ssh/remote-host/ssh-remote-platform'
import { ORCAD_TARBALL_CORE_ARTIFACTS } from '../../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { selectSupervisedOrcadBoot } from '../serve-orcad-slot-selection'

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

export const HOST = getRemoteHostPlatform('linux-x64')
export const NODE_SHA = 'a'.repeat(64)
export const ACTIVE = '0.1.0+bbbbbbbbbbbb'
export const PREVIOUS = '0.1.0+aaaaaaaaaaaa'
export const SNAPSHOT = 'before-0.1.0-bbbbbbbbbbbb'
export const PROFILE_MEMBER = 'orca-data.json'

/** Records every host command so a test can prove which work a boot did. */
export function recordingTransport(
  commands: string[],
  /** `after` runs the command and then loses its reply. */
  fail?: (command: string) => boolean | 'after',
  /** Holds a command back until the returned promise settles. */
  hold?: (command: string) => Promise<void> | undefined
) {
  type Exec = OrcadHostTransport['exec']
  const record =
    (run: Exec): Exec =>
    async (command, options) => {
      commands.push(command)
      await hold?.(command)
      const failure = fail?.(command)
      if (failure === true) {
        throw new Error('injected host command failure')
      }
      const output = await run(command, options)
      if (failure === 'after') {
        throw new Error('injected lost reply: the command ran')
      }
      return output
    }
  const wrap = (conn: OrcadHostTransport): OrcadHostTransport => ({
    ...conn,
    exec: record((command, options) => conn.exec(command, options)),
    ...(conn.execWithClosedStdin
      ? {
          execWithClosedStdin: record((command, options) =>
            conn.execWithClosedStdin!(command, options)
          )
        }
      : {}),
    ...(conn.withCommandFence
      ? { withCommandFence: (fence: string) => wrap(conn.withCommandFence!(fence)) }
      : {})
  })
  return wrap(createLocalOrcadHostTransport())
}

export async function installSlot(userDataPath: string, version: string): Promise<string> {
  const slotDir = join(userDataPath, '.orca-remote', `orcad-${version}`)
  await mkdir(join(slotDir, 'out', 'cli'), { recursive: true })
  for (const artifact of ORCAD_TARBALL_CORE_ARTIFACTS) {
    await writeFile(
      join(slotDir, artifact),
      artifact === '.runtime-node' ? `${NODE_SHA}\n` : `// ${version} ${artifact}\n`
    )
  }
  await writeFile(join(slotDir, 'out', 'package.json'), '{}')
  await writeFile(join(slotDir, '.install-complete'), '')
  return slotDir
}

export async function createProfile(
  options: { baseAppVersion?: string; versionFile?: string } = {}
) {
  const root = await mkdtemp(join(tmpdir(), 'orca-boot-selection-'))
  tempDirs.push(root)
  const appRoot = join(root, 'orca-server')
  const userDataPath = join(root, 'profile')
  await mkdir(join(appRoot, 'orcad'), { recursive: true })
  await mkdir(join(appRoot, 'bin'), { recursive: true })
  await writeFile(
    join(appRoot, 'VERSION'),
    options.versionFile ??
      `orca ${options.baseAppVersion ?? '1.4.290'}\norcad 0.1.0+111111111111\nnode 22.14.0\ntarget linux-x64-glibc\n`
  )
  await writeFile(join(appRoot, 'bin', 'orca-ide'), '#!/bin/sh\n')
  // A whole base build: every file it needs to run, its launcher, and its own pinned Node.
  for (const artifact of ORCAD_TARBALL_CORE_ARTIFACTS) {
    await mkdir(join(appRoot, 'orcad', artifact, '..'), { recursive: true })
    await writeFile(
      join(appRoot, 'orcad', artifact),
      artifact === '.runtime-node' ? `${NODE_SHA}\n` : '// base launcher\n'
    )
  }
  await writeFile(join(appRoot, 'orcad', 'out', 'package.json'), '{}')
  const baseRuntime = join(appRoot, 'runtimes', `node-${NODE_SHA}`, 'bin', 'node')
  await mkdir(join(baseRuntime, '..'), { recursive: true })
  await writeFile(baseRuntime, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`)
  await chmod(baseRuntime, 0o755)
  const runtime = join(userDataPath, '.orca-remote', 'runtimes', `node-${NODE_SHA}`, 'bin', 'node')
  await mkdir(join(runtime, '..'), { recursive: true })
  // The owner probe runs real JavaScript through the slot's pinned runtime.
  await writeFile(runtime, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`)
  await chmod(runtime, 0o755)
  await writeFile(join(userDataPath, PROFILE_MEMBER), '{"state":"before-update"}\n')
  const commands: string[] = []
  const conn = recordingTransport(commands)
  const target = { conn, host: HOST, remoteHome: userDataPath }
  const snapshotDir = join(userDataPath, '.orca-remote', 'orcad-state-snapshots', SNAPSHOT)
  const captured = await execOrcadStateMutationOr(
    target,
    captureOrcadStateSnapshotCommand(
      HOST,
      userDataPath,
      snapshotDir,
      orcadRemoteBaseDir(HOST, userDataPath)
    )
  )
  expect(parseOrcadSnapshotCapture(captured)).toBe('captured')
  const activeDir = await installSlot(userDataPath, ACTIVE)
  const previousDir = await installSlot(userDataPath, PREVIOUS)
  const recordPath = join(userDataPath, '.orca-remote', 'orcad-active.json')
  const writeRecord = (record: Partial<OrcadActivationRecord>): Promise<void> =>
    writeFile(
      recordPath,
      JSON.stringify({
        schemaVersion: 1,
        active: ACTIVE,
        previous: PREVIOUS,
        activatedAt: '2026-11-30T00:00:00.000Z',
        snapshot: {
          dirName: SNAPSHOT,
          takenBeforeVersion: ACTIVE,
          readableByVersion: PREVIOUS,
          takenAt: '2026-11-30T00:00:00.000Z'
        },
        activeAppVersion: '1.4.300',
        previousAppVersion: '1.4.295',
        ...record
      })
    )
  await writeRecord({})
  commands.length = 0
  return {
    appRoot,
    userDataPath,
    conn,
    commands,
    runtime,
    activeDir,
    previousDir,
    snapshotDir,
    recordPath,
    writeRecord,
    select: (transport: OrcadHostTransport = conn, log?: (line: string) => void) =>
      selectSupervisedOrcadBoot({ appRoot, userDataPath, conn: transport, host: HOST, log }),
    baseHashCommands: () =>
      commands.filter((command) => command.includes(join(appRoot, 'orcad', 'orcad.js')))
  }
}

export const CANDIDATE = '0.1.0+cccccccccccc'

/** Holds the profile like a candidate whose supervisor is gone; like one, it leaves its lock behind when stopped. */
export const STRANDED_SERVER = `
const fs = require('node:fs'); const lock = process.argv[1];
fs.writeFileSync(lock, JSON.stringify({ pid: process.pid }));
process.send('locked');
process.on('SIGTERM', () => process.exit(0));
setInterval(() => {}, 1000);
`

/** Real processes a test started; whatever is left is killed after the test. */
export const children: ChildProcess[] = []
afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill('SIGKILL')
  }
})

export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** A profile serving ACTIVE with CANDIDATE staged as a complete slot beside it. */
export async function createCandidateProfile() {
  const profile = await createProfile()
  const remote = join(profile.userDataPath, '.orca-remote')
  const candidateDir = await installSlot(profile.userDataPath, CANDIDATE)
  const paths = {
    intent: join(remote, 'orcad-pending-activation.json'),
    notice: join(remote, 'orcad-update-notice.json'),
    journal: join(remote, '.orcad-activation-transaction', 'transaction.json'),
    fence: join(remote, '.orcad-activation-transaction'),
    lock: join(profile.userDataPath, 'orcad.lock')
  }
  const record = async () => JSON.parse(await readFile(profile.recordPath, 'utf8'))
  const notice = async () => JSON.parse(await readFile(paths.notice, 'utf8'))
  return { ...profile, candidateDir, paths, record, notice }
}

export type CandidateProfile = Awaited<ReturnType<typeof createCandidateProfile>>

export const BUILD_HASH = 'feedfacefeedface'

/** IPC between a test and the fake candidate; not a supervisor message, so the supervisor ignores it. */
export const FAKE_CANDIDATE_MESSAGE = 'fake-candidate'

/** A real server stand-in: takes the profile only when armed, reports health, records what the record said when told to serve, and like a real candidate leaves its lock behind unless it committed. */
export const FAKE_SERVER = `
const fs = require('node:fs'); const { join } = require('node:path');
const txn = process.env.ORCA_SERVE_CANDIDATE_TXN, root = process.env.ORCA_USER_DATA;
const mode = process.env.FAKE_CANDIDATE, lock = join(root, 'orcad.lock');
const send = (body) => process.send({ type: 'orca:serve-supervisor', txn, ...body });
let committed = false;
const leave = () => { if (committed) { try { fs.rmSync(lock) } catch {} } process.exit(0) };
process.on('disconnect', leave); process.on('SIGTERM', leave);
setInterval(() => {}, 1000);
// Tells the test what it reached, so a test awaits the step instead of polling for its effect; the supervisor ignores this type.
const tell = (kind) => { if (process.connected) process.send({ type: '${FAKE_CANDIDATE_MESSAGE}', kind }) };
// Holds off until the test's go-ahead.
const whenUnstalled = (run) => { const resume = (m) => { if (m.type === '${FAKE_CANDIDATE_MESSAGE}' && m.kind === 'unstall') {
  process.off('message', resume); run() } }; process.on('message', resume); tell('stalled') };
// Like a real candidate, it is admitted to the profile only once the supervisor's reservation has ended.
// One read: the supervisor removes the owner entry and then the directory, so a separate exists check can race the removal.
const reservationEnded = (reserved) => { try { return fs.readdirSync(reserved).length === 0 }
  catch (error) { if (error.code === 'ENOENT') return true; throw error } };
// No deadline of its own: a reservation that is never released ends in the supervisor's readiness timeout.
const whenAdmitted = (run) => { const reserved = join(fs.realpathSync(root), '.profile-state-access', 'maintenance');
  const poll = setInterval(() => { if (reservationEnded(reserved)) { clearInterval(poll); run() } }, 20) };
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
    if (mode === 'never-binds') return tell('holding');
    if (mode === 'crashes-before-bound') { fs.rmSync(lock); process.exit(7); }
    const daemon = mode === 'healthy' || mode === 'stalls-before-lock' ? 'live' : 'absent';
    send({ kind: 'bound', bound: { pid: process.pid, runtimeId: 'candidate', boundEndpoint: 'ws://127.0.0.1:1',
      health: { buildHash: '${BUILD_HASH}', buildVersion: '${CANDIDATE}', terminalDaemon: { state: daemon,
        ownsFreshSessions: true, selfTest: { ok: true, coverage: 'pty-spawn', verdict: 'healthy', durationMs: 1 } } } } });
  }
  if (m.kind === 'commit') committed = true;
  if (m.kind === 'commit') { fs.copyFileSync(join(root, '.orca-remote', 'orcad-active.json'), join(root, 'record-when-serving')); tell('serving'); }
});
`
/** Like the real launcher: loads the server entry only while it matches the digest built into the launcher. */
export const FAKE_LAUNCHER = `
const { createHash } = require('node:crypto'); const { readFileSync } = require('node:fs');
const server = require('node:path').join(__dirname, 'orcad-server.js');
if (createHash('sha256').update(readFileSync(server)).digest('hex') !== '${createHash('sha256').update(FAKE_SERVER).digest('hex')}') process.exit(78);
require(server);
`
