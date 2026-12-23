import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { RemoteNodeRuntimeSelfTestError } from '../../managed-server/install/orcad-remote-node-runtime-report'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { Store } from '../../persistence/loading-store/store'
import { resolveHostServerOnConnect } from '../../ssh/host-server/ssh-host-server-on-connect'
import { SshConnectionStore } from '../../ssh/targets/ssh-connection-store'
import { setSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'
import { hostServerOnConnectDeps } from './ssh-host-server-on-connect-wiring'

it.each([
  {
    output: 'Error loading shared library libstdc++.so.6: No such file or directory',
    reason: 'runtime_missing_library',
    deploysAfterReconnect: 2
  },
  { output: 'Illegal instruction', reason: 'runtime_self_test', deploysAfterReconnect: 1 }
])(
  'after $reason, reconnecting leaves $deploysAfterReconnect deploy attempts',
  async ({ output, reason, deploysAfterReconnect }) => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-missing-library-'))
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
    const { id } = targets.addTarget({
      host: 'host.invalid',
      label: 'Alpine',
      port: 22,
      username: 'test'
    })
    const deploy = vi.fn().mockRejectedValue(new RemoteNodeRuntimeSelfTestError(127, output))
    const connect = () =>
      resolveHostServerOnConnect(targets.getTarget(id)!, {
        ...hostServerOnConnectDeps(userDataPath),
        hasTemplate: () => true,
        deploy
      })

    const refused = { route: 'unserved', reason: 'orcad_unavailable', detail: reason }
    await expect(connect()).resolves.toEqual(refused)
    await expect(connect()).resolves.toEqual(refused)
    expect(deploy).toHaveBeenCalledTimes(deploysAfterReconnect)
  }
)
