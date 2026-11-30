import { describe, expect, it, vi } from 'vitest'

import type { RpcContext } from '../../core'
import { agentLaunchSurfaceFactory } from './agent-launch-surfaces'

describe('agentLaunchSurfaceFactory terminal prompt delivery', () => {
  it('routes a still-starting reuse through the startup path for its Windows proof', async () => {
    const runtime = {
      isTerminalLaunchStarting: vi.fn((handle: string) => handle === 'starting'),
      deliverStartupFollowup: vi.fn(async () => true),
      waitForTerminal: vi.fn(async () => ({
        handle: 'running',
        condition: 'tui-idle',
        satisfied: false,
        status: 'timeout',
        exitCode: null
      }))
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal prompt delivery reads only these runtime members.
    const surfaces = agentLaunchSurfaceFactory({ runtime } as unknown as RpcContext)
    const deliver = (handle: string) =>
      surfaces.deliverTerminalPrompt?.({
        handle,
        agent: 'antigravity',
        freshLaunch: false,
        prompt: { text: 'fix the bug', delivery: 'submit' }
      })

    await expect(deliver('starting')).resolves.toBe(true)
    expect(runtime.deliverStartupFollowup).toHaveBeenCalledWith(
      'starting',
      { agent: 'antigravity', prompt: 'fix the bug' },
      { agentLaunch: true, terminalCreation: undefined }
    )

    await expect(deliver('running')).resolves.toBe(false)
    expect(runtime.deliverStartupFollowup).toHaveBeenCalledTimes(1)
    expect(runtime.waitForTerminal).toHaveBeenCalledWith(
      'running',
      expect.objectContaining({ condition: 'tui-idle' })
    )
  })
})
