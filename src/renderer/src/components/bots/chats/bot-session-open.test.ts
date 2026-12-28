import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn(),
  revealPane: vi.fn(),
  openAutomation: vi.fn(),
  listeners: new Set<(state: object, previous: object) => void>(),
  state: { activeWorkspaceKey: 'folder:elsewhere' }
}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => mocks.state,
    subscribe: (listener: (state: object, previous: object) => void) => {
      mocks.listeners.add(listener)
      return () => mocks.listeners.delete(listener)
    }
  }
}))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealFolderWorkspaceWithOutcome: vi.fn()
}))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: vi.fn()
}))
vi.mock('@/lib/open-orchestration-worker', () => ({ revealWorkerPane: mocks.revealPane }))
vi.mock('../automations/bot-automation-open', () => ({ openBotAutomation: mocks.openAutomation }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.callRuntimeRpc }))

import { runBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { openBotChatRun } from './bot-session-open'
import type { Bot } from '#shared/bot-types'

/** An external thread link still opening; `signal` aborts when a newer navigation takes over. */
function pendingThreadLink(key: string): { signal: AbortSignal } {
  let signal: AbortSignal | undefined
  void runBotThreadOpen(
    key,
    (abort) =>
      new Promise<void>((resolve) => {
        signal = abort
        abort.addEventListener('abort', () => resolve())
      })
  )
  if (!signal) {
    throw new Error('the thread link did not start')
  }
  return { signal }
}

describe('openBotChatRun', () => {
  const run = {
    automationId: 'daily',
    runId: 'run-1',
    worktreeId: 'repo::/work',
    paneKey: 'tab-1:11111111-1111-4111-8111-111111111111'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run open reads only the host.
  const pairedBot = { hostId: 'runtime:env-1' } as unknown as Bot
  const show = (workspace: string): void => {
    const previous = { ...mocks.state }
    mocks.state.activeWorkspaceKey = workspace
    mocks.listeners.forEach((listener) => listener(mocks.state, previous))
  }

  beforeEach(() => {
    mocks.callRuntimeRpc.mockReset().mockResolvedValue({ terminal: {} })
    mocks.revealPane.mockReset()
    mocks.openAutomation.mockReset()
  })

  it('cancels a pending thread link', () => {
    const link = pendingThreadLink('link')
    openBotChatRun(pairedBot, run)
    expect(link.signal.aborted).toBe(true)
  })

  it('reveals a pane the paired server still holds', async () => {
    openBotChatRun(pairedBot, run)
    await vi.waitFor(() =>
      expect(mocks.revealPane).toHaveBeenCalledWith(run.worktreeId, run.paneKey, 'runtime:env-1')
    )
    expect(mocks.openAutomation).not.toHaveBeenCalled()
  })

  it('opens the run record when the paired server no longer holds the pane', async () => {
    mocks.callRuntimeRpc.mockRejectedValue(new Error('terminal_not_found'))
    openBotChatRun(pairedBot, run)
    await vi.waitFor(() =>
      expect(mocks.openAutomation).toHaveBeenCalledWith('runtime:env-1', 'daily', 'run-1')
    )
    expect(mocks.revealPane).not.toHaveBeenCalled()
  })

  it('leaves the window where the user moved during the lookup', async () => {
    let answer = (): void => {}
    mocks.callRuntimeRpc.mockReturnValue(new Promise<void>((resolve) => (answer = resolve)))
    openBotChatRun(pairedBot, run)
    show('folder:other')
    answer()
    await new Promise((resolve) => setTimeout(resolve))
    expect(mocks.revealPane).not.toHaveBeenCalled()
    expect(mocks.openAutomation).not.toHaveBeenCalled()
  })
})
