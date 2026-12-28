import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import { localhostWorktreeLabelProxy } from '../../ports/workspace-labels/localhost-worktree-label-proxy'
import { registerLocalhostWorktreeLabelHandlers } from './localhost-worktree-labels'

vi.mock('electron', () => ({ ipcMain: { handle: () => {} } }))

function createRegisterHandler(): IpcHandleListener {
  let registered: IpcHandleListener | null = null
  registerLocalhostWorktreeLabelHandlers({} as Store, {
    handle: (channel, listener) => {
      if (channel === 'localhostWorktreeLabels:register') {
        registered = listener
      }
    }
  })
  if (!registered) {
    throw new Error('Expected localhostWorktreeLabels:register handler to be registered.')
  }
  return registered
}

describe('localhostWorktreeLabels:register IPC handler', () => {
  afterEach(() => {
    localhostWorktreeLabelProxy.unregisterWorktree('wt-feature')
    localhostWorktreeLabelProxy.unregisterWorktree('wt-primary')
    localhostWorktreeLabelProxy.unregisterWorktree('wt-blank-path')
  })

  it('preserves worktreePath so renamed and primary worktrees derive their folder-based host label', async () => {
    const register = createRegisterHandler()
    const event = {} as IpcMainInvokeEvent

    const feature = await register(event, {
      targetUrl: 'http://127.0.0.1:3000',
      projectName: 'Acme App',
      worktreeName: 'Auth refactor',
      worktreePath: '/Users/dev/worktrees/acme-app/checkout-v2',
      repoId: 'repo-1',
      worktreeId: 'wt-feature'
    })
    expect(feature).toMatchObject({ label: 'checkout-v2' })

    const primary = await register(event, {
      targetUrl: 'http://127.0.0.1:3001',
      projectName: 'Acme App',
      worktreeName: 'Primary',
      worktreePath: '/Users/dev/code/main',
      repoId: 'repo-1',
      worktreeId: 'wt-primary'
    })
    expect(primary).toMatchObject({ label: 'acme-app-main' })

    const fallback = await register(event, {
      targetUrl: 'http://127.0.0.1:3002',
      projectName: 'Acme App',
      worktreeName: 'Auth refactor',
      worktreePath: '   ',
      repoId: 'repo-1',
      worktreeId: 'wt-blank-path'
    })
    expect(fallback).toMatchObject({ label: 'auth-refactor' })
  })
})
