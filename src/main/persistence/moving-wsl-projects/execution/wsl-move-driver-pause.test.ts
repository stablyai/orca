import { expect, it, vi } from 'vitest'
import { pauseWslMoveScope } from './wsl-move-driver-pause'

const PANE = 'f8768c74-9fdd-4a08-82c2-b68c9fbcb133:0b9f6c0e-52a1-4a5e-9d3e-6a1f0c2d7e11'

it('does not sleep a program started while the shell folders were read', async () => {
  let foreground: 'shell-idle' | 'process-running' = 'shell-idle'
  const sleepWorkspaces = vi.fn(async () => ({ failedWorktreeIds: [] }))
  const paused = await pauseWslMoveScope(
    {
      gateInputs: async () => ({
        panes: [{ paneKey: PANE, foreground, scrollbackBytes: 0 }],
        chats: [],
        runningAutomationRunIds: [],
        activeDispatchIds: []
      }),
      listPanes: () => [{ paneKey: PANE, sessionId: 's1', wslDistro: 'Ubuntu' }],
      shellCwds: async () => {
        foreground = 'process-running'
        return new Map([['s1', '/home/alice/app']])
      },
      quiesce: {
        sleepWorkspaces,
        livePtyIds: () => [],
        captureRestoreHints: async () => {
          throw new Error('not reached')
        },
        proveExited: async () => ({ verdict: 'exited' })
      }
    },
    { workspaceIds: ['wt'], workspaceKeys: new Set(['wt']) }
  )
  expect(paused).toMatchObject({ code: 'wsl_move_terminals_blocked' })
  expect(sleepWorkspaces).not.toHaveBeenCalled()
})
