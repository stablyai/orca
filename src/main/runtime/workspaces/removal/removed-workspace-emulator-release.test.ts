import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { EmulatorBridge } from '../../../emulator/emulator-bridge'
import {
  closeTestStores,
  createSqliteTestStore,
  makeRepo
} from '../../../persistence/persistence-test-harness'
import { Store } from '../../../persistence/loading-store/store'
import { OrcaRuntimeService } from '../../orca-runtime'

function emulatorHost() {
  const store = createSqliteTestStore(Store, {
    dataFile: join(mkdtempSync(join(tmpdir(), 'orca-emulator-release-')), 'data.json')
  })
  store.addRepo(makeRepo({ id: 'r1' }))
  const runtime = new OrcaRuntimeService(store)
  const bridge = new EmulatorBridge()
  runtime.setEmulatorBridge(bridge)
  const ios = bridge.listBackends().find((backend) => backend.kind === 'ios')!
  const stopHelper = vi.spyOn(ios, 'stopHelperForDevice').mockResolvedValue()
  const powerOff = vi.spyOn(ios, 'shutdownDevice').mockResolvedValue()
  return { store, runtime, bridge, stopHelper, powerOff }
}

function attachSimulator(bridge: EmulatorBridge, worktreeId: string): void {
  bridge.registerActiveEmulator(
    worktreeId,
    { deviceUdid: 'SIM-A', streamUrl: '', wsUrl: '', backend: 'ios' },
    { managed: true }
  )
}

it('frees the device of a deleted workspace, sparing one another workspace still uses', async () => {
  const { store, runtime, bridge, stopHelper, powerOff } = emulatorHost()
  const [first, second] = ['/tmp/first', '/tmp/second'].map((path) => composeWorktreeId('r1', path))
  attachSimulator(bridge, first)
  attachSimulator(bridge, second)

  await runtime.removeWorktreeMetadataAndHistory(store, first)
  expect(bridge.getActiveForWorktree(first)).toBeNull()
  expect(bridge.getActiveForWorktree(second)?.deviceUdid).toBe('SIM-A')
  expect(stopHelper).not.toHaveBeenCalled()

  await runtime.removeWorktreeMetadataAndHistory(store, second)
  expect(bridge.isDeviceOccupiedByOther(undefined, 'SIM-A')).toBe(false)
  await vi.waitFor(() =>
    expect(powerOff).toHaveBeenCalledWith('SIM-A', { onlyIfBootedByOrca: true })
  )
  await closeTestStores()
})

it('frees the device of a removed project whose workspace has no terminal', async () => {
  const { store, runtime, bridge, powerOff } = emulatorHost()
  const id = composeWorktreeId('r1', '/tmp/first')
  attachSimulator(bridge, id)

  await runtime.removeProject(store.getRepos()[0])

  expect(bridge.getActiveForWorktree(id)).toBeNull()
  await vi.waitFor(() =>
    expect(powerOff).toHaveBeenCalledWith('SIM-A', { onlyIfBootedByOrca: true })
  )
  await closeTestStores()
})
