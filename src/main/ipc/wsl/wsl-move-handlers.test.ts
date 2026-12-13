import { describe, expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: (...args: unknown[]) => unknown) =>
      handlers.set(channel, listener),
    removeHandler: (channel: string) => handlers.delete(channel)
  }
}))

vi.mock('../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsAcceptNewWork: () => true,
  wslHostsGateOpen: () => true,
  wslHostsOptedIn: () => true,
  wslHostsServing: () => true
}))

// Loaded at collection, not inside the test: the handlers' import graph is large, and compiling it
// cold under the test's timeout made it time out on loaded runs.
const { registerWslMoveHandlers, WSL_MOVE_USE_HERE_RETIRED_MESSAGE } =
  await import('./wsl-move-handlers')

describe('wslMove:useProjectHereAgain', () => {
  // "Use on this computer again" is retired: a valid request from the main window still refuses.
  it('refuses every bring-back with the retired reason', async () => {
    registerWslMoveHandlers(
      () => '/tmp/orca-test-user-data',
      () => true
    )
    const result = await handlers.get('wslMove:useProjectHereAgain')?.(
      { sender: { id: 1 } },
      { kind: 'repo', id: 'repo-1', unsavedWorkspaceIds: [] }
    )
    expect(result).toEqual({
      released: false,
      reason: 'retired',
      detail: WSL_MOVE_USE_HERE_RETIRED_MESSAGE
    })
  })
})
