import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ revealPane: vi.fn(), openAutomation: vi.fn() }))

vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({}), subscribe: () => () => {} }
}))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealFolderWorkspaceWithOutcome: vi.fn()
}))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: vi.fn()
}))
vi.mock('@/lib/open-orchestration-worker', () => ({ revealWorkerPane: mocks.revealPane }))
vi.mock('../automations/bot-automation-open', () => ({ openBotAutomation: mocks.openAutomation }))

import { runBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { openBotChatRun } from './bot-session-open'
import type { Bot } from '../../../../../shared/bot-types'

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
  const pairedBot = { hostId: 'runtime:env-1' } as unknown as Bot

  it('cancels a pending thread link', () => {
    const link = pendingThreadLink('link')
    openBotChatRun(pairedBot, run)
    expect(link.signal.aborted).toBe(true)
  })
})
