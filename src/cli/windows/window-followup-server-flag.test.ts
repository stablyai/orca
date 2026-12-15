import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WindowListEntry } from '../../shared/window-ownership/window-ownership-contracts'
import { RuntimeClient } from '../runtime/client'
import { TAB_WINDOW_MOVE_HANDLERS } from './tab-window-move-command'
import { WINDOW_HANDLERS } from './window-commands'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function windowEntry(windowKey: string, title: string): WindowListEntry {
  return {
    windowKey,
    kind: 'project',
    title,
    focused: false,
    claims: [],
    view: { activeWorkspace: null, activeRepoId: null },
    live: true
  }
}

function listResult(windows: readonly WindowListEntry[]) {
  return {
    id: 'list',
    ok: true as const,
    result: { windows, claims: [], ownerByWorkspace: {} },
    _meta: { runtimeId: 'host' }
  }
}

describe('window follow-up commands keep the server selection', () => {
  it('names the selected server on the ambiguous title hint', async () => {
    const client = new RuntimeClient('/unused')
    vi.spyOn(client, 'call').mockResolvedValue(
      listResult([windowEntry('w-1', 'Acme'), windowEntry('w-2', 'Acme')])
    )

    await expect(
      WINDOW_HANDLERS['window focus']({
        flags: new Map([
          ['window', 'Acme'],
          ['environment', 'build-box']
        ]),
        client,
        cwd: '/unused',
        json: true
      })
    ).rejects.toThrow('`orca window list --environment build-box`')
  })

  it('keeps an explicit local pin when the environment is inherited', async () => {
    vi.stubEnv('ORCA_ENVIRONMENT', 'remote-env')
    const client = new RuntimeClient('/unused')
    vi.spyOn(client, 'call').mockResolvedValue(listResult([]))

    await expect(
      WINDOW_HANDLERS['window focus']({
        flags: new Map([
          ['window', 'missing'],
          ['environment', 'Local']
        ]),
        client,
        cwd: '/unused',
        json: true
      })
    ).rejects.toThrow('`orca window list --environment local`')
  })

  it('names the selected server when tab move picks a window on another server', async () => {
    const client = new RuntimeClient('/unused')
    const call = vi.spyOn(client, 'call')
    call.mockResolvedValueOnce({
      id: 'tabs',
      ok: true,
      result: {
        snapshots: [
          {
            worktree: '/repo',
            publicationEpoch: 'p1',
            snapshotVersion: 1,
            activeGroupId: 'g1',
            activeTabId: 'tab-1',
            activeTabType: 'terminal',
            tabGroups: [{ id: 'g1', activeTabId: 'tab-1', tabOrder: ['tab-1'] }],
            tabs: []
          }
        ]
      },
      _meta: { runtimeId: 'host' }
    })
    call.mockResolvedValueOnce(listResult([windowEntry('w-1', 'Main')]))
    call.mockResolvedValueOnce({
      id: 'move',
      ok: true,
      result: { ok: false, code: 'invalid_target' },
      _meta: { runtimeId: 'host' }
    })

    await expect(
      TAB_WINDOW_MOVE_HANDLERS['tab move']({
        flags: new Map([
          ['tab', 'tab-1'],
          ['window', 'w-1'],
          ['environment', 'build-box']
        ]),
        client,
        cwd: '/unused',
        json: true
      })
    ).rejects.toThrow('Pick one from `orca window list --environment build-box`.')
  })
})
