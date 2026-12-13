import { beforeEach, expect, it, vi } from 'vitest'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    })
  }
}))

vi.mock('./session-desktop-relays', () => ({
  carriedRelayStatus: vi.fn(() => undefined),
  parseCarriedDesktopRelays: vi.fn(() => null),
  registerDesktopRelayHandlers: vi.fn(() => vi.fn())
}))

vi.mock('../persistence/migrating-orcad-catalog/source/catalog/orcad-source-visibility', () => ({
  isFrozenOrcadSourceSessionPartition: vi.fn(() => false)
}))

vi.mock('../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold', () => ({
  isWslMoveWindowWriteHeld: vi.fn(() => false)
}))

import { registerSessionHandlers } from './session'

beforeEach(() => {
  handlers.clear()
})

it('skips nullish and non-plain session writes before touching the store (#18838)', () => {
  const store = {
    getWorkspaceSession: vi.fn(() => ({})),
    setWorkspaceSession: vi.fn(),
    patchWorkspaceSession: vi.fn()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the session store methods used here.
  registerSessionHandlers(store as unknown as Store, {} as OrcaRuntimeService)

  const set = handlers.get('session:set')
  const patch = handlers.get('session:patch')
  const patchEntries = handlers.get('session:patch-entries')
  expect(set).toBeDefined()
  expect(patch).toBeDefined()
  expect(patchEntries).toBeDefined()

  for (const payload of [undefined, null, new Date(0), new Map([['key', 'value']]), []]) {
    expect(set?.({}, payload)).toEqual({ status: 'skipped' })
    expect(patch?.({}, payload)).toEqual({ status: 'skipped' })
    expect(patchEntries?.({}, payload)).toEqual({ status: 'skipped' })
  }

  expect(store.setWorkspaceSession).not.toHaveBeenCalled()
  expect(store.patchWorkspaceSession).not.toHaveBeenCalled()
})
