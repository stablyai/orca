// The client asks the daemon to hold a WSL pane's startup command for the guest's ready marker,
// and leaves native Windows shells writing at once (#62268).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../wsl/daemon-wsl-passive-restore-hold', () => ({
  holdPassiveRestoreOfStoppedWslDistro: async () => {}
}))

import { DaemonPtyAdapter } from './daemon-pty-adapter'

function capturingAdapter(): { adapter: DaemonPtyAdapter; creates: Record<string, unknown>[] } {
  const creates: Record<string, unknown>[] = []
  const adapter = new DaemonPtyAdapter({
    socketPath: '/nonexistent',
    tokenPath: '/nonexistent',
    runtimeDir: '/nonexistent-runtime'
  })
  Object.assign(adapter, {
    ensureConnected: async () => {},
    client: {
      ensureConnected: async () => {},
      disconnect: () => {},
      getDaemonIdentity: () => null,
      request: async (method: string, payload: Record<string, unknown>) => {
        if (method !== 'createOrAttach') {
          throw new Error(`unexpected ${method}`)
        }
        creates.push(payload)
        return { isNew: true, snapshot: null, pid: 4100, shellState: 'pending', wslDistro: null }
      }
    }
  })
  return { adapter, creates }
}

beforeEach(() => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function requestedBarrier(opts: { cwd: string; shellOverride?: string; command?: string }) {
  const { adapter, creates } = capturingAdapter()
  try {
    await adapter.spawn({ cols: 80, rows: 24, command: 'claude', ...opts })
  } finally {
    adapter.dispose()
  }
  expect(creates).toHaveLength(1)
  return creates[0]?.shellReadySupported
}

it('asks the daemon to hold a startup command in a \\\\wsl.localhost pane', async () => {
  await expect(
    requestedBarrier({ cwd: '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo' })
  ).resolves.toBe(true)
})

it('asks the daemon to hold a startup command in a wsl.exe pane', async () => {
  await expect(requestedBarrier({ cwd: 'C:\\work', shellOverride: 'wsl.exe' })).resolves.toBe(true)
})

it.each(['cmd.exe', 'pwsh.exe', 'C:\\Program Files\\Git\\bin\\bash.exe'])(
  'leaves a %s pane writing its startup command at once',
  async (shellOverride) => {
    await expect(requestedBarrier({ cwd: 'C:\\work', shellOverride })).resolves.toBe(false)
  }
)

it('asks for no barrier when a WSL pane has no startup command', async () => {
  await expect(
    requestedBarrier({ cwd: '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo', command: undefined })
  ).resolves.toBe(false)
})
