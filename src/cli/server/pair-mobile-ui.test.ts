// Security boundary: `orca pair mobile` asks the desktop UI to open Settings > Mobile and show
// the QR on screen; its output and RPC response must never include pairing codes, tokens, or QR data.
import { describe, expect, it, vi } from 'vitest'
import { PAIR_HANDLERS } from './pair'
import type { RuntimeClient } from '../runtime/client'

describe('orca pair mobile CLI path', () => {
  it('opens Settings > Mobile on desktop and never returns or prints any pairing code or QR payload', async () => {
    const writes: string[] = []
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      writes.push(args.map(String).join(' '))
    })
    const calls: { method: string; params: unknown }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test stub implementing only the methods PAIR_HANDLERS reads
    const client = {
      isRemote: false,
      call: async (method: string, params?: unknown) => {
        calls.push({ method, params })
        return {
          ok: true,
          result: {
            opened: true,
            host: 'prod-box'
          }
        }
      }
    } as unknown as RuntimeClient

    try {
      await PAIR_HANDLERS['pair mobile']({
        client,
        flags: new Map([['target-host', 'prod-box']]),
        cwd: '/tmp',
        json: false
      })
      await PAIR_HANDLERS['pair mobile']({
        client,
        flags: new Map([['target-host', 'prod-box']]),
        cwd: '/tmp',
        json: true
      })
    } finally {
      logSpy.mockRestore()
    }

    expect(calls).toEqual([
      { method: 'desktop.openMobilePairing', params: { environmentId: 'prod-box' } },
      { method: 'desktop.openMobilePairing', params: { environmentId: 'prod-box' } }
    ])
    const combined = writes.join('\n')
    expect(combined).toContain('prod-box')
    expect(combined).not.toMatch(/orca:\/\/|pairingUrl|deviceToken|inviteToken|data:image\/png/i)
  })
})
