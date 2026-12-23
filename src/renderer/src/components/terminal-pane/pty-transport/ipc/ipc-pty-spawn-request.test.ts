import { afterEach, describe, expect, it, vi } from 'vitest'

import { spawnIpcPty } from './ipc-pty-spawn-request'
import type { IpcPtyTransportOptions, PtyTransport } from '../pty-transport-types'

const callbacks: Parameters<PtyTransport['connect']>[0]['callbacks'] = {
  onData: () => {},
  onExit: () => {}
}

function makeTransportOptions(): IpcPtyTransportOptions {
  return {
    cwd: '/repo',
    worktreeId: 'wt-1',
    launchAgent: 'antigravity',
    launchConfig: { agentArgs: '--saved', agentEnv: {} }
  }
}

describe('spawnIpcPty launchConfig override', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('omits launchConfig when connectOptions sets null despite transport default', async () => {
    const spawn = vi
      .fn<(payload: Record<string, unknown>) => Promise<{ id: string }>>()
      .mockResolvedValue({ id: 'pty-1' })
    vi.stubGlobal('window', { api: { pty: { spawn } } })

    await spawnIpcPty(makeTransportOptions(), {
      url: '',
      launchConfig: null,
      callbacks
    })

    expect(spawn).toHaveBeenCalledTimes(1)
    const payload = spawn.mock.calls[0]?.[0]
    expect(payload).toBeDefined()
    expect('launchConfig' in (payload ?? {})).toBe(false)
  })

  it('keeps transport launchConfig when connectOptions omits it', async () => {
    const spawn = vi
      .fn<(payload: Record<string, unknown>) => Promise<{ id: string }>>()
      .mockResolvedValue({ id: 'pty-1' })
    vi.stubGlobal('window', { api: { pty: { spawn } } })

    await spawnIpcPty(makeTransportOptions(), {
      url: '',
      callbacks
    })

    expect(spawn).toHaveBeenCalledTimes(1)
    const payload = spawn.mock.calls[0]?.[0]
    expect(payload?.launchConfig).toEqual({ agentArgs: '--saved', agentEnv: {} })
  })
})
