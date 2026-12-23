import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { ORCAD_LAUNCHER_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'
import type { OrcadHostTransport } from '../install/orcad-host-transport'

const remote = vi.hoisted((): { exec: ((command: string) => string) | null } => ({ exec: null }))
vi.mock('../../ssh/remote-exec/remote-exec-command', async (importOriginal) => ({
  ...(await importOriginal<typeof ExecCommandModule>()),
  execCommand: async (_conn: unknown, command: string) => {
    if (!remote.exec) {
      throw new Error('no host scripted')
    }
    return remote.exec(String(command))
  }
}))

import { activateInstalledOrcad } from './orcad-installed-activation'
import { parseOrcadActivationTransaction } from './orcad-activation-transaction'
import { withOrcadActivationIncumbentStopped } from './orcad-activation-transaction-transitions'
import { FakeOrcadHost, isReadinessRead, readyLine } from './orcad-activation-host-test-harness'
import { emptyOrcadActivationRecord, withActivatedVersion } from './orcad-activation-record'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { computeRemoteInstallDir } from '../install/remote-versioned-install'
import { ORCAD_INSTALL_MODEL } from '../install/remote-install-model'
import { NODE_RUNTIME_PIN } from '../../../shared/node-runtime/node-runtime-pin'

// The preflight artifactVersion schema demands 12 hex digits, unlike the harness's short versions.
const INCUMBENT = '0.1.0+aa0100000000'
const CANDIDATE = '0.2.0+bb0100000000'

const dirs: string[] = []
afterEach(() => {
  remote.exec = null
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** A bundle with no launcher artifact at all (`.version` only): since #54890 a standalone Bun
 * bundle's compiled `orcad` binary proves its identity, so only a bundle missing every launcher
 * candidate is unreadable. */
function launcherlessBundleDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orcad-launcherless-bundle-'))
  dirs.push(dir)
  writeFileSync(join(dir, '.version'), `${CANDIDATE}\n`)
  return dir
}

function servingHost(): FakeOrcadHost {
  const host = new FakeOrcadHost()
  host.record = JSON.stringify(
    withActivatedVersion(emptyOrcadActivationRecord(), INCUMBENT, null, new Date(0))
  )
  host.alive.add(INCUMBENT)
  host.pidFiles.add(INCUMBENT)
  return host
}

const ATOMIC_RECORD_WRITE =
  /^umask 077; printf %s '((?:[^']|'\\'')*)' > '([^']+)' && mv -f '\2' '([^']+)'$/u

function scriptHost(host: FakeOrcadHost): void {
  remote.exec = (command: string): string => {
    if (command.includes('--orcad-profile-state-preflight')) {
      const nonce = /[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/.exec(
        command
      )?.[0]
      return JSON.stringify({
        type: 'orca_profile_state_ready',
        nonce,
        runtime: 'node',
        runtimeVersion: NODE_RUNTIME_PIN.version,
        sqliteVersion: '3.51.0',
        artifactVersion: CANDIDATE,
        revision: 1
      })
    }
    const write = ATOMIC_RECORD_WRITE.exec(command)
    if (write?.[1] !== undefined && write[2]?.startsWith(`${write[3]}.partial.`) && write[3]) {
      host.write(write[3], write[1].replaceAll("'\\''", "'"))
      return ''
    }
    return host.exec(command)
  }
}

// STA-21755: hashing the candidate used to run after the incumbent stop and throw on a
// launcher-less bundle, stranding the host with no serving orcad until separate recovery.
describe('activating a bundle whose build identity is unreadable', () => {
  it('refuses before the incumbent is stopped', async () => {
    const host = servingHost()
    scriptHost(host)
    const census = {
      liveSessions: 0,
      startedSinceActivation: 0,
      daemonProtocolVersion: null,
      inProcessSessions: 0
    }
    const result = await activateInstalledOrcad(
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked execCommand answers every host command this test reaches.
        conn: {} as OrcadHostTransport,
        host: getRemoteHostPlatform('linux-x64'),
        remoteHome: '/home/u',
        localOrcadDir: launcherlessBundleDir(),
        nodePath: '/usr/bin/node',
        userDataDir: '/home/u/.orca',
        bindHost: '127.0.0.1',
        port: 7777,
        census,
        recountCensus: async () => census,
        releaseIncumbentAdmission: async () => {},
        now: () => new Date('2026-02-02T00:00:00.000Z')
      },
      CANDIDATE,
      computeRemoteInstallDir(ORCAD_INSTALL_MODEL, '/home/u', CANDIDATE),
      { retainOnError: () => {}, retain: () => {}, recovered: () => {} }
    )
    expect(result).toMatchObject({
      outcome: 'installed-not-activated',
      code: 'orcad_candidate_identity_unreadable',
      startCheckFailed: true
    })
    // The incumbent was never signaled and still serves.
    expect(host.alive.has(INCUMBENT)).toBe(true)
    expect(
      host.commands.filter((c) => c.includes('-managed-stop') || c.includes('kill -TERM'))
    ).toEqual([])
  })
})

async function activateWithCountedIncumbent(recountDelayMs = 0) {
  const host = servingHost()
  host.managedStop = 'stays'
  scriptHost(host)
  const original = remote.exec!
  let journalBeforeStop: string | null = null
  remote.exec = (command) => {
    if (command.includes('--complete-managed-stop ')) {
      journalBeforeStop = host.journal
    }
    if (isReadinessRead(command) && command.includes(INCUMBENT)) {
      const readiness = JSON.parse(readyLine(INCUMBENT))
      readiness.health.fencedManagedStop = true
      return JSON.stringify(readiness)
    }
    return original(command)
  }
  const localOrcadDir = launcherlessBundleDir()
  writeFileSync(join(localOrcadDir, ORCAD_LAUNCHER_FILENAME), 'fixture launcher')
  const census = {
    liveSessions: 1,
    startedSinceActivation: 1,
    daemonProtocolVersion: PROTOCOL_VERSION,
    inProcessSessions: 0,
    chatSessions: 1,
    activeChatSessions: 0
  }
  let clock = Date.parse('2026-02-02T00:00:00.000Z')
  const deadline = clock + recountDelayMs + 60_000
  const recount = vi.fn(async (_fenceId?: string) => {
    clock += recountDelayMs
    return { ...census, admissionClosedUntil: deadline }
  })
  const release = vi.fn(async (_fenceId?: string) => {})
  const result = await activateInstalledOrcad(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scripted host answers the exec calls.
      conn: {} as OrcadHostTransport,
      host: getRemoteHostPlatform('linux-x64'),
      remoteHome: '/srv/example',
      localOrcadDir,
      nodePath: '/usr/bin/node',
      userDataDir: '/srv/example/.orca',
      bindHost: 'localhost',
      port: 7777,
      census,
      force: 'live-terminals',
      recountCensus: recount,
      releaseIncumbentAdmission: release,
      now: () => new Date(clock)
    },
    CANDIDATE,
    computeRemoteInstallDir(ORCAD_INSTALL_MODEL, '/srv/example', CANDIDATE),
    { retainOnError: () => {}, retain: () => {}, recovered: () => {} }
  )
  return { host, result, journalBeforeStop, deadline, recount, release }
}

it('uses the counted instance for a delayed stop and leaves an unconfirmed incumbent serving', async () => {
  const { host, result, journalBeforeStop, deadline, recount, release } =
    await activateWithCountedIncumbent()
  expect(result).toMatchObject({
    outcome: 'installed-not-activated',
    code: 'orcad_outgoing_stop_incomplete'
  })
  expect(host.alive.has(INCUMBENT)).toBe(true)
  expect(host.snapshots.size).toBe(0)
  const command = host.commands.find((call) => call.includes('--complete-managed-stop '))!
  const request = JSON.parse(command.slice(command.lastIndexOf(" '{") + 2, -1))
  expect(request).toMatchObject({
    schemaVersion: 2,
    transactionId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    admissionDeadline: deadline,
    runtimeId: 'r1',
    version: INCUMBENT
  })
  expect(request).not.toHaveProperty('retireIdleDaemon')
  const journal = parseOrcadActivationTransaction(journalBeforeStop)
  expect(journal).toMatchObject({
    state: 'ok',
    transaction: { schemaVersion: 2, phase: 'prepared', stopRequest: request }
  })
  if (journal.state !== 'ok' || journal.transaction.operation !== 'activate') {
    throw new Error('Expected an activation journal')
  }
  const settled = withOrcadActivationIncumbentStopped(journal.transaction, new Date(deadline))
  expect(settled).toMatchObject({ schemaVersion: 1, phase: 'incumbent-stopped' })
  expect(settled).not.toHaveProperty('stopRequest')
  expect(recount).toHaveBeenCalledExactlyOnceWith(request.transactionId)
  expect(release).toHaveBeenCalledExactlyOnceWith(request.transactionId)
})

it('does not dispatch a managed stop after the admission deadline for dispatch passes', async () => {
  const { host, result, recount, release } = await activateWithCountedIncumbent(46_000)
  expect(result).toMatchObject({
    outcome: 'installed-not-activated',
    code: 'orcad_update_terminal_census_unavailable'
  })
  expect(host.commands.filter((command) => command.includes('--complete-managed-stop '))).toEqual(
    []
  )
  expect(host.alive.has(INCUMBENT)).toBe(true)
  expect(release).toHaveBeenCalledExactlyOnceWith(recount.mock.calls[0]?.[0])
})
