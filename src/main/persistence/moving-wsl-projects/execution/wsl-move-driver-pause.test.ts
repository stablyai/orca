import { describe, expect, it } from 'vitest'
import { pauseWslMoveScope } from './wsl-move-driver-pause'

const stuck = 'repo-1::/home/me/src/app/.claude/worktrees/old'

describe('pauseWslMoveScope', () => {
  // #61856: the refusal named nothing, and the reason only reached the console.
  it('names the workspace Sleep left awake in the refusal', async () => {
    const result = await pauseWslMoveScope(
      {
        gateInputs: async () => ({
          panes: [],
          chats: [],
          runningAutomationRunIds: [],
          activeDispatchIds: []
        }),
        listPanes: () => [],
        quiesce: {
          sleepWorkspaces: async () => ({
            failedWorktreeIds: [stuck],
            pauseReason: 'chat_unproven'
          }),
          livePtyIds: () => [],
          // The first Sleep runs before the snapshot; it never captures hints or proves exit.
          captureRestoreHints: () => Promise.reject(new Error('not used by the first Sleep')),
          proveExited: () => Promise.reject(new Error('not used by the first Sleep')),
          wait: async () => {}
        }
      },
      { workspaceIds: [stuck, 'repo-1::/home/me/src/app'], workspaceKeys: new Set() }
    )
    expect(result).toMatchObject({
      outcome: 'refused',
      code: 'wsl_move_pause_failed',
      pauseReason: 'chat_unproven',
      reasons: [expect.stringContaining('/home/me/src/app/.claude/worktrees/old')]
    })
  })

  it.each([
    ['whose turn ended just after the last attempt', 3, { panes: [] }],
    [
      'left running by an earlier run',
      Infinity,
      { code: 'wsl_move_pause_failed', pauseReason: 'chat_running' }
    ]
  ])('tries once more for a chat %s', async (_, refusals, result) => {
    let calls = 0
    const sleepWorkspaces = async () =>
      ++calls > refusals
        ? { failedWorktreeIds: [] }
        : { failedWorktreeIds: [stuck], pauseReason: 'chat_running' as const }
    await expect(
      pauseWslMoveScope(
        {
          gateInputs: async () => ({
            panes: [],
            chats: [],
            runningAutomationRunIds: [],
            activeDispatchIds: []
          }),
          listPanes: () => [],
          quiesce: {
            sleepWorkspaces,
            livePtyIds: () => [],
            captureRestoreHints: () => Promise.reject(new Error('not used by the first Sleep')),
            proveExited: () => Promise.reject(new Error('not used by the first Sleep')),
            wait: async () => {}
          }
        },
        { workspaceIds: [stuck], workspaceKeys: new Set() }
      )
    ).resolves.toMatchObject(result)
  })
})
