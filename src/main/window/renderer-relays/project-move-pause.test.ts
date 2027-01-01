import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { ProjectMovePauseRequest } from '#shared/project/move/project-move-pause'
import type { WorkspaceSleepRequest } from '#shared/workspace/lifecycle/workspace-sleep'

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

const sleepingWorkspaces = () => ({
  sleepWorkspaces: vi.fn(async ({ targets }: WorkspaceSleepRequest) =>
    targets.map(({ worktreeId }) => ({ worktreeId, chatFailed: false, receipts: [] }))
  )
})

it('has each window pause and save the workspaces it owns, in one sleep', async () => {
  const main = pausing(IN_MAIN)
  const second = pausing(IN_SECOND)
  const workspaces = sleepingWorkspaces()

  await pauseWorkspacesForProjectMove(
    ipcMain,
    (id) =>
      id === IN_SECOND ? [{ window: second.window, title: 'feature' }] : [{ window: main.window }],
    workspaces,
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
  expect(workspaces.sleepWorkspaces.mock.calls).toMatchObject([
    [{ targets: [{ worktreeId: IN_MAIN }, { worktreeId: IN_SECOND }] }]
  ])
})

it('names the window that could not prepare, and stops no terminal', async () => {
  const main = pausing(IN_MAIN)
  const second = answeringWindow((request) =>
    request.phase === 'prepare' ? { phase: 'error', error: 'ambiguous_terminal_owner' } : null
  )
  const workspaces = sleepingWorkspaces()

  await expect(
    pauseWorkspacesForProjectMove(
      ipcMain,
      (id) =>
        id === IN_SECOND
          ? [{ window: second.window, title: 'feature' }]
          : [{ window: main.window }],
      workspaces,
      [IN_MAIN, IN_SECOND]
    )
  ).rejects.toMatchObject({ message: 'ambiguous_terminal_owner', windowTitle: 'feature' })
  expect(workspaces.sleepWorkspaces).not.toHaveBeenCalled()
  expect(main.requests.at(-1)).toMatchObject({ phase: 'release' })
})

it('has a tab window pause and save its workspace too, slept once where the owner says', async () => {
  const main = pausing(IN_MAIN)
  const tab = pausing(IN_MAIN)
  const workspaces = sleepingWorkspaces()

  await pauseWorkspacesForProjectMove(
    ipcMain,
    () => [{ window: main.window }, { window: tab.window, title: 'notes.md' }],
    workspaces,
    [IN_MAIN]
  )

  expect(tab.requests).toMatchObject([
    { phase: 'prepare', worktreeIds: [IN_MAIN] },
    { phase: 'persist', successfulWorktreeIds: [IN_MAIN] },
    { phase: 'release' }
  ])
  expect(workspaces.sleepWorkspaces.mock.calls[0][0].targets).toHaveLength(1)
})

it('refuses before any terminal stops when a workspace changed windows meanwhile', async () => {
  const main = pausing(IN_MAIN)
  const second = pausing(IN_MAIN)
  const workspaces = sleepingWorkspaces()
  let owner = main

  const paused = pauseWorkspacesForProjectMove(
    ipcMain,
    () => [{ window: owner.window }],
    workspaces,
    [IN_MAIN]
  )
  owner = second

  await expect(paused).rejects.toThrow('project_move_pause_windows_changed')
  expect(workspaces.sleepWorkspaces).not.toHaveBeenCalled()
  expect(main.requests.at(-1)).toMatchObject({ phase: 'release' })
})

it.each(['prepare', 'persist'] as const)(
  'refuses when a tab was pulled out into a window that never paused, after the %s answers',
  async (lastPhase) => {
    const main = pausing(IN_MAIN)
    const tab = pausing(IN_MAIN)
    const { sleepWorkspaces } = sleepingWorkspaces()
    let pulledOut = false
    const paused = pauseWorkspacesForProjectMove(
      ipcMain,
      () => {
        // Its last answer is in before the windows are read again.
        const answered = main.requests.some(({ phase }) => phase === lastPhase)
        return pulledOut && answered
          ? [{ window: main.window }, { window: tab.window, title: 'notes.md' }]
          : [{ window: main.window }]
      },
      {
        sleepWorkspaces: (request) => {
          pulledOut = true
          return sleepWorkspaces(request)
        }
      },
      [IN_MAIN]
    )

    await expect(paused).rejects.toThrow('project_move_pause_windows_changed')
    expect(main.requests.some(({ phase }) => phase === 'persist')).toBe(lastPhase === 'persist')
  }
)

it('stops no terminal when the main window reloads while the second still prepares', async () => {
  const main = pausing(IN_MAIN)
  let answerSecond = (): void => {}
  const second = answeringWindow(({ phase, requestId, protocol }) => {
    if (phase === 'prepare') {
      answerSecond = () =>
        void ipcMain.emit(
          'ui:projectMovePauseResponse',
          { sender: second.window.webContents },
          { requestId, protocol, phase, targets: [target(IN_SECOND)] }
        )
    }
    return null
  })
  const workspaces = sleepingWorkspaces()

  const paused = pauseWorkspacesForProjectMove(
    ipcMain,
    (id) =>
      id === IN_SECOND ? [{ window: second.window, title: 'feature' }] : [{ window: main.window }],
    workspaces,
    [IN_MAIN, IN_SECOND]
  )
  await vi.waitFor(() => expect(main.requests).toHaveLength(1))
  await Promise.resolve()
  main.window.webContents.emit('did-start-navigation', {}, 'app://orca', false, true)
  answerSecond()

  await expect(paused).rejects.toMatchObject({
    message: 'project_move_pause_renderer_unavailable',
    windowTitle: undefined
  })
  expect(workspaces.sleepWorkspaces).not.toHaveBeenCalled()
})

it('refuses at once, naming no window to close, when the second window closes during the sleep', async () => {
  const main = pausing(IN_MAIN)
  const second = pausing(IN_SECOND)
  const { sleepWorkspaces } = sleepingWorkspaces()

  const paused = pauseWorkspacesForProjectMove(
    ipcMain,
    (id) =>
      id === IN_SECOND ? [{ window: second.window, title: 'feature' }] : [{ window: main.window }],
    {
      sleepWorkspaces: (request) => {
        second.window.emit('closed')
        return sleepWorkspaces(request)
      }
    },
    [IN_MAIN, IN_SECOND]
  )

  await expect(paused).rejects.toMatchObject({
    message: 'project_move_pause_renderer_unavailable',
    windowTitle: undefined
  })
  expect(main.requests.at(-1)).toMatchObject({ phase: 'release' })
})

it.each([
  {
    failure: 'never answers',
    onPrepare: () => vi.advanceTimersByTimeAsync(20_000),
    expected: { message: 'project_move_pause_renderer_timeout', windowTitle: 'feature' }
  },
  {
    failure: 'reloads',
    onPrepare: (window: BrowserWindow) =>
      window.webContents.emit('did-start-navigation', {}, 'app://orca', false, true),
    expected: { message: 'project_move_pause_renderer_unavailable', windowTitle: undefined }
  }
])(
  'stops no terminal and releases the main window when the second window $failure',
  async ({ onPrepare, expected }) => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    const main = pausing(IN_MAIN)
    const second = answeringWindow(() => null)
    const workspaces = sleepingWorkspaces()

    const paused = pauseWorkspacesForProjectMove(
      ipcMain,
      (id) =>
        id === IN_SECOND
          ? [{ window: second.window, title: 'feature' }]
          : [{ window: main.window }],
      workspaces,
      [IN_MAIN, IN_SECOND]
    )
    const refused = expect(paused).rejects.toMatchObject(expected)
    await onPrepare(second.window)
    await refused

    expect(workspaces.sleepWorkspaces).not.toHaveBeenCalled()
    expect(main.requests.at(-1)).toMatchObject({ phase: 'release' })
  }
)
