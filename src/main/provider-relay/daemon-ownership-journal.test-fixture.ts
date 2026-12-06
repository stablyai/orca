import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment
} from '../../shared/app-lifecycle/app-environment'
import { daemonRuntimeDirFor } from '../daemon/endpoint/publication/daemon-runtime-dir'
import { getDaemonSocketPath, getDaemonTokenPath } from '../daemon/launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../daemon/protocol/daemon-protocol-version'
import { providerRelayOwnershipJournal } from '../daemon/provider-relay/provider-relay-directory'
import { profileStateAccessBootIdentity } from '../persistence/profile-state/access/profile-state-access-identity'
import { readPosixProcessRow } from '../provider-process/provider-process-row-read'

/** What a record says instead of the truth, for a test of one binding. */
type RecordAs = { ownerPid?: number; bootId?: string; hostname?: string; statePath?: string }

export type TestDaemon = {
  pid: number
  socketPath: string
  tokenPath: string
  protocolVersion: number
  /** Ends the daemon process and waits until it is gone. */
  end: () => Promise<void>
}

type Journal = {
  runtimeDir: string
  directory: string
  /** Null until `publish`: daemons started before it journal nothing. */
  recordAs: RecordAs | null
  groups: number[]
}

let current: Journal | null = null

/**
 * A data root for this test's app, with its daemons' runtime folder and ownership journal under
 * it. After `publish`, each daemon `startTestDaemon` starts leaves the record a daemon writes when
 * it launches agents as process groups it owns; without one, the journal says nothing about how
 * that daemon launches.
 */
export async function openTestDaemonOwnershipJournal(): Promise<{
  publish: (as?: RecordAs) => Promise<void>
  remove: () => Promise<void>
}> {
  const userData = await mkdtemp(join(tmpdir(), 'orca-ownership-journal-'))
  // Test files can share a realm: the environment found here is put back on `remove`.
  const previous = hasAppEnvironment() ? getAppEnvironment() : null
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => process.cwd(),
    getVersion: () => '1.4.291',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  const runtimeDir = daemonRuntimeDirFor(userData)
  const journal: Journal = {
    runtimeDir,
    directory: resolve(providerRelayOwnershipJournal(runtimeDir)),
    recordAs: null,
    groups: []
  }
  await mkdir(journal.directory, { recursive: true, mode: 0o700 })
  current = journal
  return {
    publish: async (as = {}) => {
      journal.recordAs = as
    },
    remove: async () => {
      for (const pgid of journal.groups.splice(0)) {
        try {
          process.kill(-pgid, 'SIGKILL')
        } catch {
          // Already gone.
        }
      }
      if (current === journal) {
        current = null
      }
      if (previous) {
        setAppEnvironment(previous)
      }
      await rm(userData, { recursive: true, force: true })
    }
  }
}

/**
 * A process standing in for a daemon start of this test's app: its command line is a daemon's,
 * launched for the runtime folder's socket and token with `launchNonce`. Ends with the journal.
 * `protocolVersion`: an older one makes it a daemon an earlier build of the app left running.
 */
export async function startTestDaemon(
  launchNonce: string,
  protocolVersion = PROTOCOL_VERSION
): Promise<TestDaemon> {
  const journal = current
  if (!journal) {
    throw new Error('no test ownership journal in use')
  }
  const socketPath = getDaemonSocketPath(journal.runtimeDir, protocolVersion)
  const tokenPath = getDaemonTokenPath(journal.runtimeDir, protocolVersion)
  // Two commands, so the shell stays as the process that carries the arguments.
  const daemon = spawn(
    '/bin/sh',
    [
      '-c',
      'sleep 600; :',
      join(journal.runtimeDir, 'daemon-entry.js'),
      '--socket',
      socketPath,
      '--token',
      tokenPath,
      '--pid-record',
      join(journal.runtimeDir, 'daemon.pid'),
      '--launch-nonce',
      launchNonce,
      '--entry-path',
      join(journal.runtimeDir, 'daemon-entry.js')
    ],
    { detached: true, stdio: 'ignore' }
  )
  if (daemon.pid === undefined) {
    throw new Error('no daemon pid')
  }
  journal.groups.push(daemon.pid)
  if (journal.recordAs) {
    await writeRecord(journal, daemon.pid, journal.recordAs)
  }
  const pid = daemon.pid
  return {
    pid,
    socketPath,
    tokenPath,
    protocolVersion,
    end: async () => {
      const exited = once(daemon, 'exit')
      process.kill(-pid, 'SIGKILL')
      await exited
    }
  }
}

async function writeRecord(journal: Journal, daemonPid: number, as: RecordAs): Promise<void> {
  const ownerPid = as.ownerPid ?? daemonPid
  const owner = await readPosixProcessRow(ownerPid)
  if (!owner || owner === 'unverifiable') {
    throw new Error('no process row for the journal owner')
  }
  const nonce = randomUUID()
  const agent = { ...owner, pid: 2 ** 22 + 1, ppid: ownerPid, pgid: 2 ** 22 + 1 }
  const record = {
    version: 1,
    nonce,
    hostname: as.hostname ?? hostname(),
    statePath: as.statePath ?? journal.directory,
    bootId: as.bootId ?? profileStateAccessBootIdentity(),
    owner,
    leader: agent,
    watcher: { ...agent, pid: 2 ** 22 + 2, pgid: 2 ** 22 + 2 },
    pgid: agent.pgid
  }
  await writeFile(join(journal.directory, `${nonce}.json`), JSON.stringify(record), {
    mode: 0o600
  })
}
