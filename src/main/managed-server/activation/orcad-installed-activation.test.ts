import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import type * as InstallLockModule from '../install/remote-install-lock'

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
vi.mock('../install/remote-install-lock', async (importOriginal) => ({
  ...(await importOriginal<typeof InstallLockModule>()),
  acquireInstallLock: async (...args: Parameters<typeof InstallLockModule.acquireInstallLock>) => {
    activeHost?.acquireFence(args[3])
  }
}))

import { activateInstalledOrcad } from './orcad-installed-activation'
import { withOrcadActivationLock } from './orcad-activation-lock'
import { parseOrcadActivationTransaction } from './orcad-activation-transaction'
import { OrcadStopDispatchRefusedError } from '../lifecycle/orcad-managed-remote-stop'
import { settleOrcadDecommissionStop } from '../lifecycle/orcad-decommission-stop'
import { FakeOrcadHost } from './orcad-activation-host-test-harness'
import { emptyOrcadActivationRecord, withActivatedVersion } from './orcad-activation-record'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { computeRemoteInstallDir } from '../install/remote-versioned-install'
import { ORCAD_INSTALL_MODEL } from '../install/remote-install-model'
import { NODE_RUNTIME_PIN } from '../../../shared/node-runtime/node-runtime-pin'
import { ORCAD_LAUNCHER_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  ORCAD_COMPLETE_MANAGED_STOP_FLAG,
  type OrcadManagedStopRequest
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'

// The preflight artifactVersion schema demands 12 hex digits, unlike the harness's short versions.
const INCUMBENT = '0.1.0+aa0100000000'
const CANDIDATE = '0.2.0+bb0100000000'

const dirs: string[] = []
let activeHost: FakeOrcadHost | undefined
afterEach(() => {
  remote.exec = null
  activeHost = undefined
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
    return host.exec(command)
  }
}

it('keeps the incumbent and releases the journal when Disconnect wins during stop preparation', async () => {
  const host = servingHost()
  activeHost = host
  scriptHost(host)
  const run = remote.exec!
  remote.exec = (command) => {
    const journal =
      /printf %s '([\s\S]+)' > '[^']+' && mv -f '[^']+' '([^']+transaction\.json)'$/u.exec(command)
    if (journal) {
      host.write(journal[2], journal[1])
      return ''
    }
    return run(command).replace('"stopRequests":1', '"stopRequests":1,"fencedManagedStop":true')
  }
  const bundle = launcherlessBundleDir()
  writeFileSync(join(bundle, ORCAD_LAUNCHER_FILENAME), 'fixture launcher')
  const now = new Date('2026-02-02T00:00:00.000Z')
  const census = {
    liveSessions: 0,
    startedSinceActivation: 0,
    daemonProtocolVersion: null,
    inProcessSessions: 0,
    updateBlockingChats: 0,
    admissionClosedUntil: now.getTime() + 60_000
  }
  const options = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the simulated host handles SSH commands.
    conn: {} as OrcadHostTransport,
    host: getRemoteHostPlatform('linux-x64'),
    remoteHome: '/fixture-home',
    localOrcadDir: bundle,
    nodePath: '/usr/bin/node',
    userDataDir: '/fixture-profile',
    bindHost: 'localhost',
    port: 7777,
    census,
    recountCensus: async () => census,
    releaseIncumbentAdmission: async () => {},
    now: () => now,
    beforeIncumbentStop: () => {
      const journal = parseOrcadActivationTransaction(host.journal)
      if (journal.state === 'ok' && journal.transaction.phase === 'stop-requested') {
        throw new OrcadStopDispatchRefusedError('The checked update was disconnected.')
      }
    }
  }
  const remoteDir = computeRemoteInstallDir(ORCAD_INSTALL_MODEL, options.remoteHome, CANDIDATE)
  const result = await withOrcadActivationLock(
    options,
    (lock) => activateInstalledOrcad(options, CANDIDATE, remoteDir, lock),
    () => Promise.reject(new Error('fixture activation lock was busy'))
  )
  expect(result).toMatchObject({
    outcome: 'installed-not-activated',
    reason: expect.stringContaining('The checked update was disconnected.')
  })
  expect([...host.alive]).toEqual([INCUMBENT])
  expect(host.journal).toBeNull()
  expect(host.fence).toBe(false)
})

it('withdraws a Windows stop when Disconnect wins during request staging', async () => {
  let disconnected = false
  const request: OrcadManagedStopRequest = {
    schemaVersion: 2,
    transactionId: 'transaction',
    version: INCUMBENT,
    runtimeId: 'runtime',
    instance: { pid: 1, startedAtMs: null, nonce: 'instance', lockPath: 'C:\\orca\\orcad.lock' },
    admissionDeadline: 60_000
  }
  remote.exec = (command) => {
    if (command.includes(ORCAD_COMPLETE_MANAGED_STOP_FLAG)) {
      throw new Error('The stop reached the host.')
    }
    return `__ORCAD_RUNTIME__ ${Buffer.from('C:\\orca\\node.exe').toString('base64')}`
  }
  const result = await settleOrcadDecommissionStop(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stop only stages the request and uses the simulated exec.
      conn: {
        writeFile: async () => {
          disconnected = true
        }
      } as unknown as OrcadHostTransport,
      host: getRemoteHostPlatform('win32-x64'),
      remoteHome: 'C:\\fixture-home',
      nodePath: 'C:\\orca\\node.exe',
      userDataDir: 'C:\\orca',
      bindHost: 'localhost',
      port: 7777,
      beforeStopDispatch: () => {
        if (disconnected) {
          throw new OrcadStopDispatchRefusedError('The checked update was disconnected.')
        }
      }
    },
    request,
    () => true
  )
  expect(result).toMatchObject({
    state: 'withdrawn',
    reason: 'The checked update was disconnected.'
  })
})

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
