import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { TERMINAL_HANDLERS } from './terminal'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('terminal split --retry-split incompatible host hint', () => {
  it('keeps the selected server on the terminal list follow-up command', async () => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    vi.spyOn(client, 'getCliStatus').mockResolvedValue({
      id: 'status',
      ok: true,
      _meta: { runtimeId: 'runtime-1' },
      result: {
        app: { running: true, pid: 1 },
        runtime: { state: 'ready', reachable: true, runtimeId: 'runtime-1', capabilities: [] },
        graph: { state: 'ready' }
      }
    })

    const split = (flags: Map<string, string | boolean>) =>
      TERMINAL_HANDLERS['terminal split']({ flags, client, cwd: '/unused', json: true })

    await expect(
      split(
        new Map([
          ['retry-split', 'leaf-1'],
          ['environment', 'build-box']
        ])
      )
    ).rejects.toThrow('`orca terminal list --json --environment build-box`')

    await expect(
      split(
        new Map([
          ['retry-split', 'leaf-1'],
          ['environment', 'Local']
        ])
      )
    ).rejects.toThrow('`orca terminal list --json --environment local`')

    await expect(split(new Map([['retry-split', 'leaf-1']]))).rejects.toThrow(
      '`orca terminal list --json` for the pane instead.'
    )
  })
})
