import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { OrcadManagedDeployResult } from '#shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  ORCAD_STARTUP_FAILURE_PREFIX,
  ORCAD_WATCHER_READINESS_TIMEOUT
} from '#shared/remote-runtime/orcad-lifecycle/orcad-startup-failure'
import { hostServerOnConnectDeps } from '../../ipc/ssh/ssh-host-server-on-connect-wiring'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { SshConnectionStore } from '../targets/ssh-connection-store'
import { setSshTargetRegistryStore } from '../targets/ssh-target-registry'
import { resolveHostServerOnConnect } from './ssh-host-server-on-connect'

function createHarness() {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-preflight-unavailable-'))
  onTestFinished(async () => {
    setSshTargetRegistryStore(null)
    vi.restoreAllMocks()
    await closeTestStores()
    rmSync(userDataPath, { recursive: true, force: true })
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const targets = new SshConnectionStore(
    createSqliteTestStore(Store, { dataFile: join(userDataPath, 'orca-data.json') })
  )
  setSshTargetRegistryStore(targets)
  const addHost = (label: string) =>
    targets.addTarget({ host: 'host.invalid', label, port: 22, username: 'test' })
  const connect = (targetId: string, deploy: () => Promise<OrcadManagedDeployResult>) =>
    resolveHostServerOnConnect(targets.getTarget(targetId)!, {
      ...hostServerOnConnectDeps(userDataPath),
      hasTemplate: () => true,
      deploy
    })
  return { targets, addHost, connect }
}

const deferredPreflight = (reason: string): OrcadManagedDeployResult => ({
  outcome: 'deferred',
  candidateVersion: '1.0.0+abcdef123456',
  code: 'orcad_candidate_preflight_failed',
  reason,
  forceable: false
})

const createdResult: OrcadManagedDeployResult = {
  outcome: 'created',
  environment: {
    id: 'env-1',
    name: 'Host',
    createdAt: 0,
    updatedAt: 0,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [{ id: 'ep-1', kind: 'websocket', label: 'SSH', endpoint: 'ws://127.0.0.1:6768' }],
    preferredEndpointId: 'ep-1'
  },
  activeVersion: '1.0.0+abcdef123456'
}

it('remembers permanent loader and architecture preflight failures as unavailable', async () => {
  const { targets, addHost, connect } = createHarness()

  const glibcHost = addHost('OldGlibc')
  const glibcDeploy = vi
    .fn()
    .mockResolvedValue(
      deferredPreflight(
        'Candidate profile preflight failed; the incumbent was not stopped: Command "orcad" failed (exit 127): /lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.34\' not found (required by /home/u/.orca-remote/orcad)'
      )
    )
  await expect(connect(glibcHost.id, glibcDeploy)).resolves.toEqual({
    route: 'unserved',
    reason: 'orcad_unavailable',
    detail: 'native_preflight'
  })
  await expect(connect(glibcHost.id, glibcDeploy)).resolves.toEqual({
    route: 'unserved',
    reason: 'orcad_unavailable',
    detail: 'native_preflight'
  })
  expect(glibcDeploy).toHaveBeenCalledTimes(1)
  expect(targets.getTarget(glibcHost.id)?.managedServerUnavailable?.reason).toBe('native_preflight')

  const cxxHost = addHost('OldLibstdcxx')
  const cxxDeploy = vi
    .fn()
    .mockResolvedValue(
      deferredPreflight(
        'Candidate profile preflight failed; the incumbent was not stopped: Command "orcad" failed (exit 1): /usr/lib/libstdc++.so.6: version `GLIBCXX_3.4.30\' not found'
      )
    )
  await expect(connect(cxxHost.id, cxxDeploy)).resolves.toEqual({
    route: 'unserved',
    reason: 'orcad_unavailable',
    detail: 'native_preflight'
  })
  expect(targets.getTarget(cxxHost.id)?.managedServerUnavailable?.reason).toBe('native_preflight')

  const muslHost = addHost('OldMusl')
  const muslDeploy = vi
    .fn()
    .mockResolvedValue(
      deferredPreflight(
        'Candidate profile preflight failed; the incumbent was not stopped: Command "orcad" failed (exit 127): Error relocating /home/u/.orca-remote/orcad: __isoc23_strtol: symbol not found'
      )
    )
  await expect(connect(muslHost.id, muslDeploy)).resolves.toEqual({
    route: 'unserved',
    reason: 'orcad_unavailable',
    detail: 'native_preflight'
  })
  expect(targets.getTarget(muslHost.id)?.managedServerUnavailable?.reason).toBe('native_preflight')

  const archHost = addHost('WrongArch')
  const archDeploy = vi
    .fn()
    .mockResolvedValue(
      deferredPreflight(
        'Candidate profile preflight failed; the incumbent was not stopped: Command "orcad" failed (exit 126): /bin/sh: 1: /home/u/.orca-remote/orcad: Exec format error'
      )
    )
  await expect(connect(archHost.id, archDeploy)).resolves.toEqual({
    route: 'unserved',
    reason: 'orcad_unavailable',
    detail: 'unsupported_host'
  })
  await expect(connect(archHost.id, archDeploy)).resolves.toEqual({
    route: 'unserved',
    reason: 'orcad_unavailable',
    detail: 'unsupported_host'
  })
  expect(archDeploy).toHaveBeenCalledTimes(1)
  expect(targets.getTarget(archHost.id)?.managedServerUnavailable?.reason).toBe('unsupported_host')
})

it('treats a missing shared library during preflight as host-fixable so reconnect reprobes', async () => {
  const { targets, addHost, connect } = createHarness()
  const host = addHost('Alpine')
  const deploy = vi
    .fn<() => Promise<OrcadManagedDeployResult>>()
    .mockResolvedValueOnce(
      deferredPreflight(
        'Candidate profile preflight failed; the incumbent was not stopped: Command "orcad" failed (exit 127): Error loading shared library libstdc++.so.6: No such file or directory (needed by /home/u/.orca-remote/orcad)'
      )
    )
    .mockResolvedValueOnce(createdResult)

  await expect(connect(host.id, deploy)).resolves.toEqual({
    route: 'unserved',
    reason: 'orcad_unavailable',
    detail: 'runtime_missing_library'
  })
  expect(targets.getTarget(host.id)?.managedServerUnavailable).toBeUndefined()

  await expect(connect(host.id, deploy)).resolves.toEqual({
    route: 'managed',
    environmentId: 'env-1'
  })
  expect(deploy).toHaveBeenCalledTimes(2)
})

it('surfaces real reason and allows retry for non-library preflight and pty self-test failures', async () => {
  const { targets, addHost, connect } = createHarness()

  const genericReason =
    'Candidate profile preflight failed; the incumbent was not stopped: Command "orcad" failed (exit 1): orcad: failed to start: Error: ENOSPC: no space left on device, mkdtemp \'/tmp/orca-profile-preflight-abc\''
  const genericHost = addHost('Ubuntu')
  const genericDeploy = vi
    .fn<() => Promise<OrcadManagedDeployResult>>()
    .mockResolvedValueOnce(deferredPreflight(genericReason))
    .mockResolvedValueOnce(createdResult)

  await expect(connect(genericHost.id, genericDeploy)).resolves.toEqual({
    route: 'unserved',
    reason: 'deferred',
    code: 'orcad_candidate_preflight_failed',
    detail: genericReason
  })
  expect(targets.getTarget(genericHost.id)?.managedServerUnavailable).toBeUndefined()
  await expect(connect(genericHost.id, genericDeploy)).resolves.toEqual({
    route: 'managed',
    environmentId: 'env-1'
  })
  expect(genericDeploy).toHaveBeenCalledTimes(2)

  const watcherHost = addHost('WatcherBusy')
  const watcherLine = `${ORCAD_WATCHER_READINESS_TIMEOUT}; the inotify instance limit (fs.inotify.max_user_instances) may be exhausted.`
  const watcherDeploy = vi
    .fn()
    .mockResolvedValue(
      deferredPreflight(
        `Candidate profile preflight failed; the incumbent was not stopped: Command "orcad" failed (exit 1): ${ORCAD_STARTUP_FAILURE_PREFIX} Error: ${watcherLine}\n    at preflight`
      )
    )
  await expect(connect(watcherHost.id, watcherDeploy)).resolves.toEqual({
    route: 'unserved',
    reason: 'deferred',
    code: 'orcad_candidate_preflight_failed',
    detail: watcherLine
  })
  expect(targets.getTarget(watcherHost.id)?.managedServerUnavailable).toBeUndefined()

  const ptyHost = addHost('PtyBusy')
  const ptyReason =
    "The candidate's PTY self-test failed (unresponsive). The host is listening but cannot create a terminal. Nothing was activated."
  const ptyDeploy = vi
    .fn<() => Promise<OrcadManagedDeployResult>>()
    .mockResolvedValueOnce({
      outcome: 'deferred',
      candidateVersion: '1.0.0+abcdef123456',
      code: 'orcad_activation_pty_self_test_failed',
      reason: ptyReason,
      forceable: false
    })
    .mockResolvedValueOnce(createdResult)

  await expect(connect(ptyHost.id, ptyDeploy)).resolves.toEqual({
    route: 'unserved',
    reason: 'deferred',
    code: 'orcad_activation_pty_self_test_failed',
    detail: ptyReason
  })
  expect(targets.getTarget(ptyHost.id)?.managedServerUnavailable).toBeUndefined()
  await expect(connect(ptyHost.id, ptyDeploy)).resolves.toEqual({
    route: 'managed',
    environmentId: 'env-1'
  })
  expect(ptyDeploy).toHaveBeenCalledTimes(2)
})
