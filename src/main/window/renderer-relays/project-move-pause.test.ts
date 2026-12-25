import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import type { ProjectMovePauseRequest } from '../../../shared/project/move/project-move-pause'
import type { WorkspaceSleepRequest } from '../../../shared/workspace/lifecycle/workspace-sleep'

const { ipcMain } = await vi.hoisted(async () => ({
  ipcMain: new (await import('node:events')).EventEmitter()
}))
vi.mock('electron', () => ({ ipcMain }))

const { pauseWorkspacesForProjectMove } = await import('./project-move-pause')

const IN_MAIN = 'repo::/work/app'
const IN_SECOND = 'repo::/work/app-feature'

function answeringWindow(answer: (request: ProjectMovePauseRequest) => object | null) {
  const requests: ProjectMovePauseRequest[] = []
  const webContents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    send: (_channel: string, request: ProjectMovePauseRequest) => {
      requests.push(request)
      const response = answer(request)
      if (response) {
        const { requestId, protocol } = request
        queueMicrotask(() =>
          ipcMain.emit(
            'ui:projectMovePauseResponse',
            { sender: webContents },
            { requestId, protocol, ...response }
          )
        )
      }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pause uses only these window members.
  const window = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => false
  }) as unknown as BrowserWindow
  return { window, requests }
}

const target = (worktreeId: string) => ({
  worktreeId,
  terminalHost: { kind: 'self' as const },
  chatHosts: []
})

const pausing = (worktreeId: string) =>
  answeringWindow((request) => {
    switch (request.phase) {
      case 'prepare':
        return { phase: 'prepare', targets: [target(worktreeId)] }
      case 'persist':
        return { phase: 'persist' }
      case 'release':
        return null
    }
  })

const sleepRuntime = () => ({
  sleepWorkspaces: vi.fn(async ({ targets }: WorkspaceSleepRequest) =>
    targets.map(({ worktreeId }) => ({ worktreeId, chatFailed: false, receipts: [] }))
  )
})

it('has each window pause and save the workspaces it owns, in one sleep', async () => {
  const main = pausing(IN_MAIN)
  const second = pausing(IN_SECOND)
  const runtime = sleepRuntime()

  await pauseWorkspacesForProjectMove(
    (id) =>
      id === IN_SECOND ? { window: second.window, title: 'feature' } : { window: main.window },
    runtime,
    [IN_MAIN, IN_SECOND]
  )

  expect(main.requests).toMatchObject([
    { phase: 'prepare', worktreeIds: [IN_MAIN] },
    { phase: 'persist', successfulWorktreeIds: [IN_MAIN] },
    { phase: 'release' }
  ])
  expect(second.requests).toMatchObject([
    { phase: 'prepare', worktreeIds: [IN_SECOND] },
    { phase: 'persist', successfulWorktreeIds: [IN_SECOND] },
    { phase: 'release' }
  ])
  expect(runtime.sleepWorkspaces.mock.calls).toMatchObject([
    [{ targets: [{ worktreeId: IN_MAIN }, { worktreeId: IN_SECOND }] }]
  ])
})

it('names the window that could not prepare, and stops no terminal', async () => {
  const main = pausing(IN_MAIN)
  const second = answeringWindow((request) =>
    request.phase === 'prepare' ? { phase: 'error', error: 'ambiguous_terminal_owner' } : null
  )
  const runtime = sleepRuntime()

  await expect(
    pauseWorkspacesForProjectMove(
      (id) =>
        id === IN_SECOND ? { window: second.window, title: 'feature' } : { window: main.window },
      runtime,
      [IN_MAIN, IN_SECOND]
    )
  ).rejects.toMatchObject({ message: 'ambiguous_terminal_owner', windowTitle: 'feature' })
  expect(runtime.sleepWorkspaces).not.toHaveBeenCalled()
  expect(main.requests.at(-1)).toMatchObject({ phase: 'release' })
})
