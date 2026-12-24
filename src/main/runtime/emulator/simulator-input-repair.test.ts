import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import type { EmulatorSessionInfo } from '../../emulator/emulator-types'

const guest = vi.hoisted(() => ({ blocked: true, onFlagRead: () => {}, restarts: 0 }))

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: async ({ args }: { args: string[] }) => {
    if (args.includes('kickstart')) {
      guest.restarts += 1
      return { code: 0, stdout: '', stderr: '' }
    }
    guest.onFlagRead()
    const flag = guest.blocked ? 1 : 0
    return { code: 0, stdout: `com.apple.coredevice.dtuhidd.active ${flag}\n`, stderr: '' }
  }
}))

const { SimulatorInputRepair } = await import('./simulator-input-repair')

const session = (deviceUdid: string): EmulatorSessionInfo => ({
  deviceUdid,
  backend: 'ios',
  wsUrl: '',
  streamUrl: '',
  axUrl: ''
})

describe('SimulatorInputRepair', () => {
  let active: EmulatorSessionInfo
  const ended: string[] = []
  const bridge = {
    getActiveForWorktree: () => active,
    exec: async () => {
      guest.restarts += 1
    },
    kill: async (device = '') => ({ deviceUdid: device, worktreeIds: ['workspace'] })
  }
  const create = () => new SimulatorInputRepair(({ deviceUdid }) => ended.push(deviceUdid))

  beforeEach(() => {
    active = session('confirmed')
    guest.blocked = true
    guest.onFlagRead = () => {}
    guest.restarts = 0
    ended.length = 0
  })

  it('restarts nothing when the workspace switches simulators after the confirmation', async () => {
    guest.onFlagRead = () => {
      active = session('other')
    }

    await expect(
      create().repair(bridge, 'workspace', { device: 'confirmed', worktree: 'workspace' })
    ).rejects.toMatchObject({ code: 'emulator_no_active' })
    expect([guest.restarts, ended]).toEqual([0, []])
  })

  it('restarts once for overlapping requests', async () => {
    const repair = create()
    const params = { device: 'confirmed', worktree: 'workspace' }

    await expect(
      Promise.all([
        repair.repair(bridge, 'workspace', params),
        repair.repair(bridge, 'workspace', params)
      ])
    ).resolves.toEqual([{ repaired: true }, { repaired: true }])
    expect([guest.restarts, ended]).toEqual([1, ['confirmed']])
  })
})
