import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withFallback } from '../web-fallback-api'
import { createWebWorkspaceSessionApi } from './web-workspace-session-api'
import { patchHostSlice } from '../../../lib/workspace/persistence/workspace-session-host-entries-write'
import { AcknowledgedWorkspaceSessionEntries } from '../../../lib/workspace/persistence/workspace-session-acknowledged-entries'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { saveStoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'

const REMOTE_HOST_ID: ExecutionHostId = 'runtime:web-1'

describe('createWebWorkspaceSessionApi', () => {
  beforeEach(() => {
    const store = new Map<string, string>()
    const storage = {
      get length() {
        return store.size
      },
      key: (index: number) => [...store.keys()][index] ?? null,
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value)
      },
      removeItem: (key: string) => {
        store.delete(key)
      },
      clear: () => {
        store.clear()
      }
    }
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('window', { localStorage: storage })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('persists remote host session patches through withFallback without crashing on patchEntries', async () => {
    const wrapped = withFallback(createWebWorkspaceSessionApi(), [])
    const sessionApi = wrapped.session
    if (!sessionApi) {
      throw new Error('Expected web session API')
    }
    expect(sessionApi.patchEntries).toBeUndefined()
    expect(sessionApi.confirmRehydration).toBeUndefined()
    expect(sessionApi.releaseRehydrationBarrier).toBeUndefined()
    expect(sessionApi.setPureClientFrozen).toBeUndefined()
    expect(sessionApi.onPureClientFrozenChanged).toBeUndefined()
    expect(sessionApi.listPureClientFrozen).toBeUndefined()
    expect(sessionApi.savePureClientDesktopOverlay).toBeUndefined()

    const acknowledged = new AcknowledgedWorkspaceSessionEntries()
    await expect(
      patchHostSlice(
        sessionApi,
        {
          activeRepoId: 'repo-1',
          activeWorktreeId: 'repo-1::/wt',
          lastVisitedAtByWorktreeId: { 'repo-1::/wt': 1234 }
        },
        REMOTE_HOST_ID,
        acknowledged
      )
    ).resolves.toBeUndefined()

    const stored = await sessionApi.get(REMOTE_HOST_ID)
    expect(stored.activeRepoId).toBe('repo-1')
    expect(stored.activeWorktreeId).toBe('repo-1::/wt')
    expect(stored.lastVisitedAtByWorktreeId).toEqual({ 'repo-1::/wt': 1234 })
  })

  it('reopens the active workspace after a reload while a server is paired', async () => {
    saveStoredWebRuntimeEnvironment({
      id: 'web-env-1',
      name: 'Orca Server',
      createdAt: 1,
      updatedAt: 1,
      lastUsedAt: null,
      runtimeId: null,
      preferredEndpointId: 'ws-1',
      endpoints: [
        {
          id: 'ws-1',
          kind: 'websocket',
          label: 'WebSocket',
          endpoint: 'ws://127.0.0.1:1',
          deviceToken: 'token',
          publicKeyB64: 'key'
        }
      ]
    })
    const sessionApi = createWebWorkspaceSessionApi().session!
    await sessionApi.set({
      ...getDefaultWorkspaceSession(),
      activeRepoId: 'repo-1',
      activeWorktreeId: 'repo-1::/srv/repo'
    })

    const reloaded = await sessionApi.get()

    expect(reloaded.activeRepoId).toBe('repo-1')
    expect(reloaded.activeWorktreeId).toBe('repo-1::/srv/repo')
  })

  it('keeps emptied tabsByWorktree rows across reload while stripping persisted terminal tabs', async () => {
    saveStoredWebRuntimeEnvironment({
      id: 'web-env-1',
      name: 'Orca Server',
      createdAt: 1,
      updatedAt: 1,
      lastUsedAt: null,
      runtimeId: null,
      preferredEndpointId: 'ws-1',
      endpoints: [
        {
          id: 'ws-1',
          kind: 'websocket',
          label: 'WebSocket',
          endpoint: 'ws://127.0.0.1:1',
          deviceToken: 'token',
          publicKeyB64: 'key'
        }
      ]
    })
    const sessionApi = createWebWorkspaceSessionApi().session!
    const emptiedWorktreeId = 'repo-1::/srv/emptied'
    const liveWorktreeId = 'repo-1::/srv/live'
    const persistedTab = {
      id: 'web-terminal-1',
      ptyId: 'remote-pty-1',
      worktreeId: liveWorktreeId,
      title: 'Terminal 1',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }

    await sessionApi.set({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        [emptiedWorktreeId]: [],
        [liveWorktreeId]: [persistedTab]
      }
    })
    const reloaded = await sessionApi.get()
    expect(reloaded.tabsByWorktree).toEqual({ [emptiedWorktreeId]: [] })

    await sessionApi.patch(
      {
        tabsByWorktree: {
          [emptiedWorktreeId]: [],
          [liveWorktreeId]: [persistedTab]
        }
      },
      REMOTE_HOST_ID
    )
    const reloadedRemote = await sessionApi.get(REMOTE_HOST_ID)
    expect(reloadedRemote.tabsByWorktree).toEqual({ [emptiedWorktreeId]: [] })
  })
})
