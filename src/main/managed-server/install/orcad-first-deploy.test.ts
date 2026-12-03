import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { ORCAD_NODE_RUNTIME_IDENTITY } from '../../../shared/remote-runtime/orcad-distribution/orcad-node-runtime-identity'
import { ORCAD_SERVER_TARGET_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { BUILD_HASH, FakeOrcadHost, OLD } from '../activation/orcad-activation-host-test-harness'
import { unusedOrcadHostTransport } from '../testing/managed-host-transport.test-fixture'
import { acquireInstallLock } from './remote-install-lock'
import { uploadRemoteInstallDirectory } from './remote-install-transfers'
import { writeAtomicOrcadRemoteRecord } from './orcad-remote-record-file'
import { computeLocalOrcadBuildHash } from './orcad-local-build-hash'
import { deployOrcad, stageOrcad, type OrcadDeployOptions } from './orcad-remote-deploy'
import { REMOTE_NODE_RUNTIME_READY } from './orcad-remote-node-runtime-report'

vi.mock('../../ssh/remote-exec/remote-exec-command', { spy: true })
vi.mock('./remote-install-lock', { spy: true })
vi.mock('./orcad-remote-record-file', { spy: true })
vi.mock('./orcad-local-build-hash', { spy: true })
vi.mock('./remote-install-transfers', () => ({
  uploadRemoteInstallDirectory: vi.fn(async () => {}),
  writeRemoteInstallFile: vi.fn(async () => {})
}))

const NEW = '0.2.0+bb0100000000'
const REMOTE_DIR = `/home/work/.orca-remote/orcad-${NEW}`
const IDLE = { liveSessions: 0, startedSinceActivation: 0, daemonProtocolVersion: 3 }
let host: FakeOrcadHost
let localOrcadDir: string
let installed: boolean
let profileOperations: string[]
let onRoomCheck: () => void

const stageOptions = () => ({
  conn: unusedOrcadHostTransport(),
  host: getRemoteHostPlatform('linux-x64'),
  remoteHome: '/home/work',
  localOrcadDir,
  runtimeCacheRoot: localOrcadDir
})

function deploy(overrides: Partial<OrcadDeployOptions> = {}) {
  return deployOrcad({
    ...stageOptions(),
    nodePath: '/usr/bin/node',
    userDataDir: '/home/work/.orca',
    bindHost: '127.0.0.1',
    port: 7777,
    census: IDLE,
    recountCensus: async () => IDLE,
    releaseIncumbentAdmission: async () => {},
    readinessTimeoutMs: 100,
    sleep: async () => {},
    ...overrides
  })
}

beforeEach(() => {
  host = new FakeOrcadHost()
  localOrcadDir = mkdtempSync(join(tmpdir(), 'orcad-first-deploy-'))
  writeFileSync(join(localOrcadDir, '.version'), NEW)
  writeFileSync(join(localOrcadDir, ORCAD_SERVER_TARGET_FILENAME), 'linux-x64-glibc217')
  installed = false
  profileOperations = []
  onRoomCheck = () => {}
  vi.mocked(computeLocalOrcadBuildHash).mockReturnValue(BUILD_HASH)
  vi.mocked(acquireInstallLock).mockImplementation(async (_conn, path, _host, options) => {
    if (path !== REMOTE_DIR) {
      host.acquireFence(options)
    }
  })
  vi.mocked(writeAtomicOrcadRemoteRecord).mockImplementation(async (_target, path, contents) => {
    profileOperations.push(path.endsWith('transaction.json') ? 'journal' : 'commit')
    host.write(path, contents)
  })
  vi.mocked(execCommand).mockImplementation(async (_conn, command) => {
    if (command.includes(REMOTE_NODE_RUNTIME_READY)) {
      return REMOTE_NODE_RUNTIME_READY
    }
    if (command.includes('echo OK || echo MISSING')) {
      return installed ? 'OK' : 'MISSING'
    }
    if (command.startsWith('touch ') && command.includes('.install-complete')) {
      installed = true
    }
    const preflight = /--orcad-profile-state-preflight '([^']+)'/u.exec(command)
    if (preflight) {
      profileOperations.push('preflight')
      return JSON.stringify({
        type: 'orca_profile_state_ready',
        nonce: preflight[1],
        ...ORCAD_NODE_RUNTIME_IDENTITY,
        artifactVersion: NEW,
        sqliteVersion: '3.51.0',
        revision: 1
      })
    }
    if (command.includes('orca-runtime.json')) {
      profileOperations.push('owner')
    }
    if (command.includes('SNAPSHOT_SPACE UNMEASURED')) {
      profileOperations.push('room')
      onRoomCheck()
      return 'SNAPSHOT_SPACE 0 0 /dev/test 10000 1 9999 1% /'
    }
    return host.exec(command)
  })
})

afterEach(() => {
  vi.clearAllMocks()
  rmSync(localOrcadDir, { recursive: true, force: true })
})

it('stages and reuses a slot without consulting or changing activation state', async () => {
  host.record = 'unreadable activation record'
  host.alive.add(OLD)
  await expect(stageOrcad(stageOptions())).resolves.toEqual({
    fullVersion: NEW,
    remoteDir: REMOTE_DIR,
    outcome: 'uploaded'
  })
  await expect(stageOrcad(stageOptions())).resolves.toMatchObject({ outcome: 'reused' })
  expect(host.record).toBe('unreadable activation record')
  expect(host.fence).toBe(false)
  expect(
    host.commands.some((command) =>
      /orcad-active\.json|echo LOCKED|transaction\.json/u.test(command)
    )
  ).toBe(false)
  expect(profileOperations).toEqual([])
  expect([...host.alive]).toEqual([OLD])
})

it('commits a healthy first activation after rechecking the owner', async () => {
  await expect(deploy()).resolves.toMatchObject({ outcome: 'installed-and-activated' })
  expect(profileOperations.slice(0, 5)).toEqual(['preflight', 'owner', 'room', 'owner', 'journal'])
  expect(host.activeVersion()).toBe(NEW)
  expect([...host.alive]).toEqual([NEW])
})

it('leaves a competing managed slot untouched after it activates during a forced first upload', async () => {
  const peer = FakeOrcadHost.deployedOld()
  vi.mocked(uploadRemoteInstallDirectory).mockImplementationOnce(async () => {
    host.record = peer.record
    host.alive.add(OLD)
    host.pidFiles.add(OLD)
  })

  await expect(deploy({ force: true })).resolves.toMatchObject({
    outcome: 'installed-not-activated',
    code: 'orcad_initial_active_slot_changed',
    freshlyInstalled: true
  })
  expect(host.record).toBe(peer.record)
  expect([...host.alive]).toEqual([OLD])
  expect(profileOperations).toEqual([])
  expect(host.commands.some((command) => /kill -TERM|-managed-stop|nohup/u.test(command))).toBe(
    false
  )
})

it('refuses an unmanaged owner that returns during the room check, before journaling', async () => {
  onRoomCheck = () => host.alive.add('external')

  await expect(deploy()).resolves.toMatchObject({
    outcome: 'installed-not-activated',
    code: 'orcad_initial_runtime_live',
    freshlyInstalled: true
  })
  expect(profileOperations).toEqual(['preflight', 'owner', 'room', 'owner'])
  expect([...host.alive]).toEqual(['external'])
  expect(host.record).toBeNull()
  expect(host.snapshots.size).toBe(0)
  expect(host.commands.some((command) => /kill -TERM|nohup/u.test(command))).toBe(false)
})
