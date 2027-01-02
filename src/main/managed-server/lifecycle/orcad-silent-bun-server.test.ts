// Which silence may stop a Bun server: only silence on the port that server itself published.
import { spawnSync } from 'node:child_process'
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pinnedNodeRuntimeAsset } from '#shared/node-runtime/node-runtime-pin'
import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'
import { sshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { FakeOrcadHost } from '../activation/orcad-activation-host-test-harness'
import {
  emptyOrcadActivationRecord,
  withActivatedVersion
} from '../activation/orcad-activation-record'
import type { OrcadSlotOptions } from '../activation/orcad-recovery-slot'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import type * as PreflightModule from '../install/launch/orcad-remote-preflight'
import type * as InstallLockModule from '../install/install-lock/remote-install-lock'
import { ORCAD_INSTALL_MODEL } from '../install/remote-install-model'
import type * as BunDeployModule from './orcad-bun-deploy'
import { wakeManagedOrcadUnlessCrashLooping } from './orcad-managed-crash-loop'
import { leaveSilentBunServer } from './orcad-managed-serving'

const BUN = '0.2.0+bb01bb01bb01'
const NODE = '0.2.0+cc01cc01cc01'
const NODE_SHA = pinnedNodeRuntimeAsset('linux-x64-glibc').executableSha256
const PID = 9999
const CHILD_PID = 10_000
const PREFERRED_PORT = 6768
const PUBLISHED_PORT = 6801

type FakeRemote = {
  /** A real folder standing in for /home/u, where the Bun program is looked for. */
  home: string | null
  host: FakeOrcadHost | null
  /** The Node slot's files in `home`; its server dies at once while one of them is missing. */
  nodeFiles: string[]
  /** The Node program in `home`; no start gets past it while it cannot be executed. */
  nodeProgram: string | null
  crashes: boolean
  answering: number[]
  /** Null: the file is missing. */
  readiness: string | null
  readinessError: string | null
  uptimeSeconds: number
  serverCpuPerSecond: number
  childCpu: number
  childCpuPerSecond: number
  childLeavesAfterMs: number
  threadState: string
  /** The kernel function that thread sleeps in. */
  threadWait: string
  /** What /proc/<pid>/io counted after so many seconds. */
  written: (seconds: number) => { calls: number; disk: number }
  childWritten: (seconds: number) => { calls: number; disk: number }
}
const remote = vi.hoisted((): FakeRemote => ({
  home: null,
  host: null,
  nodeFiles: [],
  nodeProgram: null,
  crashes: false,
  answering: [],
  readiness: null,
  readinessError: null,
  uptimeSeconds: 1000,
  serverCpuPerSecond: 0,
  childCpu: 0,
  childCpuPerSecond: 0,
  childLeavesAfterMs: Infinity,
  threadState: 'S',
  threadWait: 'futex_wait_queue',
  written: () => ({ calls: 0, disk: 0 }),
  childWritten: () => ({ calls: 90, disk: 4096 })
}))

function readyLine(pid: number): string {
  return `${JSON.stringify({
    type: 'orca_server_ready',
    boundEndpoint: `ws://127.0.0.1:${PUBLISHED_PORT}`,
    health: { pid }
  })}\n`
}

/** Runs the host's own check for real, against files, ports and a clock that only exist here. */
function runHostCheck(script: string): Promise<string> {
  const { promise, resolve } = Promise.withResolvers<string>()
  let now = 0
  let said = ''
  let exited = false
  const stat = (state: string, parent: number, cpu: number) =>
    `1 (orcad) ${state} ${parent} ${Array(9).fill('0').join(' ')} ${cpu} ${Array(8).fill('0').join(' ')}`
  const readFileSync = (path: string): string => {
    if (path === 'readiness-file' && (remote.readinessError || remote.readiness === null)) {
      throw Object.assign(new Error(path), { code: remote.readinessError ?? 'ENOENT' })
    }
    const io = ({ calls, disk }: { calls: number; disk: number }) =>
      `rchar: 7\nwchar: ${calls}\nwrite_bytes: ${disk}\n`
    const files: Record<string, string> = {
      'pid-file': `${PID}\n`,
      'readiness-file': remote.readiness ?? '',
      '/proc/uptime': `${remote.uptimeSeconds} 0`,
      [`/proc/${PID}/stat`]: stat('S', 1, (now / 1000) * remote.serverCpuPerSecond),
      [`/proc/${CHILD_PID}/stat`]: stat(
        'S',
        PID,
        remote.childCpu + (now / 1000) * remote.childCpuPerSecond
      ),
      [`/proc/${PID}/io`]: io(remote.written(now / 1000)),
      [`/proc/${CHILD_PID}/io`]: io(remote.childWritten(now / 1000)),
      [`/proc/${PID}/task/${PID}/stat`]: stat('S', 1, 0),
      [`/proc/${PID}/task/${PID}/wchan`]: 'ep_poll',
      [`/proc/${PID}/task/77/stat`]: stat(remote.threadState, 1, 0),
      [`/proc/${PID}/task/77/wchan`]: remote.threadWait
    }
    return files[path]
  }
  const readdirSync = (path: string): string[] => {
    const own = path === `/proc/${PID}/task` ? [`${PID}`, '77'] : []
    const child = now > remote.childLeavesAfterMs ? [] : [`${CHILD_PID}`]
    return path === '/proc' ? ['uptime', `${PID}`, ...child] : own
  }
  const get = ({ port }: { port: number }, onAnswer: () => void) => ({
    on: (event: string, listener: () => void) => {
      if (event === 'error' && !exited) {
        queueMicrotask(remote.answering.includes(port) ? onAnswer : listener)
      }
    }
  })
  runInNewContext(script, {
    URL,
    require: (name: string) => (name === 'node:http' ? { get } : { readFileSync, readdirSync }),
    process: {
      argv: ['node', 'pid-file', 'readiness-file'],
      exit: () => {
        exited = true
        resolve(said)
      }
    },
    console: { log: (word: string) => (said ||= word) },
    Date: { now: () => now },
    setTimeout: (task: () => void, delayMs: number) => {
      now += delayMs
      queueMicrotask(task)
    }
  })
  return promise
}

vi.mock('../../ssh/remote-exec/remote-exec-command', async (original) => ({
  ...(await original<typeof ExecCommandModule>()),
  execCommand: async (_conn: unknown, command: string) => {
    const check = /"\$orcad_runtime" -e '(const (?:http|fs) = [\s\S]+? (?:ask|look)\(\);)' '/u.exec(
      command
    )?.[1]
    if (check) {
      return runHostCheck(check.replaceAll(`'\\''`, `'`))
    }
    const write = /printf %s '([\s\S]+)' > '[^']+' && \{ .+ mv -f '[^']+' '([^']+)'; \}$/u.exec(
      command
    )
    if (write?.[1] && write[2]) {
      remote.host?.write(write[2], write[1])
      return ''
    }
    if (command.includes('GNU_LIBC_VERSION')) {
      return 'glibc 2.39\n'
    }
    if (remote.home && command.includes('__ORCAD_BUILD_HASH__') && command.includes(BUN)) {
      // The fence guard ahead of it reads a file that only the simulated host has.
      const line = command.slice(command.indexOf('if [ -f')).replaceAll('/home/u', remote.home)
      const { status, stdout } = spawnSync('/bin/sh', ['-c', line], { encoding: 'utf8' })
      if (status) {
        throw sshCommandExitError(command, status, stdout)
      }
      return stdout
    }
    if (remote.home && command.includes('for f in ')) {
      const line = command.slice(command.indexOf('(cd ')).replaceAll('/home/u', remote.home)
      return spawnSync('/bin/sh', ['-c', line], { encoding: 'utf8' }).stdout
    }
    if (remote.home && command.includes('echo kept')) {
      const line = command.slice(command.indexOf('[ -e ')).replaceAll('/home/u', remote.home)
      return spawnSync('/bin/sh', ['-c', line], { encoding: 'utf8' }).stdout
    }
    if (command.includes('nohup') && remote.nodeProgram && !executable(remote.nodeProgram)) {
      throw sshCommandExitError(command, 78, '')
    }
    const answer = remote.host?.exec(command)
    if (command.includes('nohup') && (remote.crashes || !remote.nodeFiles.every(existsSync))) {
      remote.host?.alive.clear()
    }
    return answer
  }
}))
vi.mock('../install/install-lock/remote-install-lock', async (original) => ({
  ...(await original<typeof InstallLockModule>()),
  acquireInstallLock: async (...args: Parameters<typeof InstallLockModule.acquireInstallLock>) => {
    remote.host?.acquireFence(args[3])
  }
}))
vi.mock('../install/launch/orcad-remote-preflight', async (original) => ({
  ...(await original<typeof PreflightModule>()),
  preflightInstalledOrcad: async () => ({})
}))

vi.mock('../../orcad/artifact-slots/orcad-artifact-materializer', () => ({
  materializeOrcadArtifact: async () => {
    if (!remote.home || remote.nodeFiles.length === 0) {
      throw new Error('This app has no server files.')
    }
    return join(remote.home, 'app')
  }
}))
vi.mock('./orcad-bun-deploy', async (original) => ({
  ...(await original<typeof BunDeployModule>()),
  installOrcadSlot: async () => {
    remote.nodeFiles.forEach(writeFile)
    // An install nobody needed would show as a server that starts.
    remote.crashes = false
  }
}))

function writeFile(path: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, path.endsWith('.runtime-node') ? NODE_SHA : NODE, { mode: 0o755 })
}

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const host = new FakeOrcadHost()
  host.record = JSON.stringify(
    withActivatedVersion(emptyOrcadActivationRecord(), BUN, null, new Date(0))
  )
  host.alive.add(BUN)
  host.pidFiles.add(BUN)
  host.runtimeFallback = JSON.stringify({
    schemaVersion: 1,
    pairs: [{ bun: BUN, node: NODE, bunRuntime: '1.5.0' }],
    crashes: [],
    failed: null
  })
  remote.host = host
  Object.assign(remote, {
    answering: [],
    readiness: `starting\n${readyLine(PID)}`,
    readinessError: null,
    uptimeSeconds: 1000,
    serverCpuPerSecond: 0,
    childCpu: 0,
    childCpuPerSecond: 0,
    childLeavesAfterMs: Infinity,
    threadState: 'S',
    threadWait: 'futex_wait_queue',
    written: () => ({ calls: 0, disk: 0 }),
    childWritten: () => ({ calls: 90, disk: 4096 })
  })
})
afterEach(() => vi.restoreAllMocks())

function bunSlot(): OrcadSlotOptions {
  const target = { id: 'box', label: 'box', host: 'box', port: 22, username: 'u' }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the simulated host answers every command.
    conn: { getConnectGeneration: () => 1, getTarget: () => target } as OrcadHostTransport,
    host: getRemoteHostPlatform('linux-x64'),
    remoteHome: '/home/u',
    userDataDir: '/home/u/.orca',
    nodePath: '',
    bindHost: '127.0.0.1',
    port: PREFERRED_PORT
  }
}

function leaveServerAskedForAtPreferredPort(): Promise<boolean> {
  return leaveSilentBunServer(bunSlot(), 'box')
}

it('keeps a healthy Bun server that serves another port than the preferred one', async () => {
  remote.answering = [PUBLISHED_PORT]
  expect(await leaveServerAskedForAtPreferredPort()).toBe(false)
  expect(remote.host?.alive.has(BUN)).toBe(true)
  expect(remote.host?.activeVersion()).toBe(BUN)
})

it('moves to the Node server when the Bun server is silent, whoever answers the preferred port', async () => {
  remote.answering = [PREFERRED_PORT]
  expect(await leaveServerAskedForAtPreferredPort()).toBe(true)
  expect(remote.host?.alive.has(BUN)).toBe(false)
  expect(remote.host?.activeVersion()).toBe(NODE)
})

it.each([null, '', 'starting\n'])(
  'moves on when it hangs before publishing a port: %j',
  async (file) => {
    remote.readiness = file
    expect(await leaveServerAskedForAtPreferredPort()).toBe(true)
    expect(remote.host?.alive.has(BUN)).toBe(false)
    expect(remote.host?.activeVersion()).toBe(NODE)
  }
)

it('moves on when a hanging server only refreshes its lock file and has an idle Node child', async () => {
  remote.readiness = ''
  remote.written = (seconds) => ({ calls: 96 * Math.floor(seconds / 60), disk: 0 })
  remote.childWritten = (seconds) => ({ calls: 8 * Math.floor(seconds / 5), disk: 0 })
  expect(await leaveServerAskedForAtPreferredPort()).toBe(true)
  expect(remote.host?.activeVersion()).toBe(NODE)
})

// Stopping a start in the middle of a data upgrade could damage that data.
it.each([
  ['its child process works', { readiness: '', childCpuPerSecond: 2 }],
  [
    'it works on after a busy child left it',
    { readiness: '', childCpu: 600, childLeavesAfterMs: 10_000, serverCpuPerSecond: 4 }
  ],
  [
    'it writes a few bytes every 3 seconds to a Windows folder',
    {
      readiness: '',
      written: (seconds: number) => ({ calls: 2 * Math.floor(seconds / 3), disk: 0 })
    }
  ],
  [
    'it writes one large block to a Windows folder',
    { readiness: '', written: (seconds: number) => ({ calls: seconds < 60 ? 0 : 65_536, disk: 0 }) }
  ],
  [
    'its child process writes to a disk',
    {
      readiness: '',
      childWritten: (seconds: number) => ({ calls: 0, disk: seconds < 60 ? 0 : 65_536 })
    }
  ],
  [
    'it writes through a mapped file to its disk',
    { readiness: '', written: (seconds: number) => ({ calls: 0, disk: seconds < 60 ? 0 : 65_536 }) }
  ],
  ['a thread waits for a file lock', { readiness: '', threadWait: 'locks_lock_inode_wait' }],
  ['a thread sleeps where the kernel does not say', { readiness: '', threadWait: '0' }],
  ['a thread waits for the disk', { readiness: '', threadState: 'D' }],
  ['a thread waits for its turn on a busy host', { readiness: '', threadState: 'R' }],
  ['it is younger than 3 minutes', { readiness: '', uptimeSeconds: 170 }],
  ['its port file cannot be read', { readinessError: 'EACCES' }],
  ['its port file names another process', { readiness: readyLine(PID + 1) }]
])('keeps a server without a known port while %s', async (_what, state) => {
  Object.assign(remote, state)
  expect(await leaveServerAskedForAtPreferredPort()).toBe(false)
  expect(remote.host?.alive.has(BUN)).toBe(true)
})

it.skipIf(process.platform === 'win32')(
  'starts the Node server when the Bun program is gone, but not while the home cannot be read',
  async () => {
    remote.home = mkdtempSync(join(tmpdir(), 'orcad-gone-'))
    remote.host?.alive.clear()
    remote.host?.pidFiles.add(NODE)
    try {
      const wake = () => wakeManagedOrcadUnlessCrashLooping('env-gone', 'box', bunSlot())
      await expect(wake()).rejects.toThrow('failed (exit 1)')
      expect(remote.host?.activeVersion()).toBe(BUN)

      mkdirSync(join(remote.home, '.orca-remote'))
      expect((await wake()).outcome).toBe('started')
      expect(remote.host?.alive.has(NODE)).toBe(true)
    } finally {
      rmSync(remote.home, { recursive: true })
      remote.home = null
    }
  }
)

// The terminal daemon and the servers of other Orca versions run from the same shared Node program.
it.skipIf(process.platform === 'win32').each([
  ['installs a server again whose Node program is gone', null, 'started', NODE],
  ['never replaces a Node program that is there', 'other bytes', 'failed', 'other bytes']
])('%s', async (_what, present, outcome, after) => {
  const home = mkdtempSync(join(tmpdir(), 'orcad-node-gone-'))
  const slots = join(home, '.orca-remote')
  const nodeProgram = join(slots, 'runtimes', `node-${NODE_SHA}`, 'bin', 'node')
  const files = ORCAD_INSTALL_MODEL.requiredArtifacts(bunSlot().host, 'linux-x64-glibc')
  const nodeFiles = [...files.map((file) => join(slots, `orcad-${NODE}`, file)), nodeProgram]
  Object.assign(remote, { home, nodeFiles, nodeProgram })
  ;[...nodeFiles, join(home, 'app', '.version')].forEach(writeFile)
  if (present) {
    writeFileSync(nodeProgram, present)
    chmodSync(nodeProgram, 0o644)
  } else {
    rmSync(nodeProgram)
  }
  remote.host?.alive.clear()
  remote.host?.pidFiles.add(NODE)
  Object.assign(remote.host ?? {}, {
    record: JSON.stringify(
      withActivatedVersion(emptyOrcadActivationRecord(), NODE, null, new Date(0))
    )
  })
  try {
    const wake = wakeManagedOrcadUnlessCrashLooping(`env-node-${outcome}`, 'box', bunSlot())
    expect(
      await wake.then(
        (done) => done.outcome,
        () => 'failed'
      )
    ).toBe(outcome)
    expect(readFileSync(nodeProgram, 'utf8')).toBe(after)
  } finally {
    rmSync(home, { recursive: true })
    Object.assign(remote, { home: null, nodeFiles: [], nodeProgram: null })
  }
})

it.skipIf(process.platform === 'win32').each([
  ['installs a server again that dies because one of its files is gone', false, 'started'],
  ['leaves the files of a server alone that dies with all of them in place', true, 'failed']
])('%s', async (_what, crashes, outcome) => {
  const home = mkdtempSync(join(tmpdir(), 'orcad-file-gone-'))
  const slot = join(home, '.orca-remote', `orcad-${NODE}`)
  const files = ORCAD_INSTALL_MODEL.requiredArtifacts(bunSlot().host, 'linux-x64-glibc')
  const nodeFiles = files.map((file) => join(slot, file))
  Object.assign(remote, { home, nodeFiles, crashes })
  ;[...nodeFiles, join(home, 'app', '.version')].forEach(writeFile)
  if (!crashes) {
    rmSync(join(slot, 'orcad-server.js'))
  }
  remote.host?.alive.clear()
  remote.host?.pidFiles.add(NODE)
  Object.assign(remote.host ?? {}, {
    record: JSON.stringify(
      withActivatedVersion(emptyOrcadActivationRecord(), NODE, null, new Date(0))
    )
  })
  try {
    const wake = wakeManagedOrcadUnlessCrashLooping(`env-${outcome}`, 'box', {
      ...bunSlot(),
      readinessTimeoutMs: 1
    })
    expect(
      await wake.then(
        (done) => done.outcome,
        () => 'failed'
      )
    ).toBe(outcome)
  } finally {
    rmSync(home, { recursive: true })
    Object.assign(remote, { home: null, nodeFiles: [], crashes: false })
  }
})
