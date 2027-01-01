import { describe, expect, it, vi } from 'vitest'
import { refuseUnsupportedServerStartOptions } from './worker-start-remote-surface'
import { serverStartOptions } from '../../../../../../orchestration/federation/remote-owned/remote-owned-start-options'
import type { WorkerStartInput } from '../worker-start-input'

describe('worker-start --on a server that runs its own workers, with --surface', () => {
  it('forwards the surface to a server that takes it', async () => {
    const takes = vi.fn(async (capability: string) => capability.startsWith('orchestration.'))

    await expect(
      refuseUnsupportedServerStartOptions({ surface: 'chat' }, 'box', takes)
    ).resolves.toBe(undefined)
    expect(takes).toHaveBeenCalledWith('orchestration.worker-start-surface.v1')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the option filter reads only these fields.
    const params = { spec: 'w', from: 'term_c', on: 'box', surface: 'chat' } as WorkerStartInput
    expect(serverStartOptions(params)).toMatchObject({ surface: 'chat' })
  })

  it('refuses before the start when the server would strip it', async () => {
    await expect(
      refuseUnsupportedServerStartOptions({ surface: 'terminal' }, 'box', async () => false)
    ).rejects.toThrow(/Connected server box cannot start a worker as a chat or a terminal/)
  })

  it('refuses a copy before forwarding to a server without copies', async () => {
    await expect(
      refuseUnsupportedServerStartOptions({ agent: 'claude.work' }, 'box', async () => false)
    ).rejects.toThrow(/claude.work/)
  })

  it('asks the server nothing when no surface is picked', async () => {
    const takes = vi.fn(async () => false)

    await refuseUnsupportedServerStartOptions({}, 'box', takes)
    expect(takes).not.toHaveBeenCalled()
  })
})
