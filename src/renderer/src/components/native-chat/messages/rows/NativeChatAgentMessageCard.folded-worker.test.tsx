// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { foldedWorkerMailFixture } from '../../../../../../shared/agent-session/orchestration-mail.test-fixture'
import type { OrchestrationSessionWorker } from '../../../../../../shared/orchestration-session-workers'
import { NativeChatWorkersContext } from '../../native-chat-workers-context'
import { NativeChatAgentMessageCard } from './NativeChatAgentMessageCard'

afterEach(cleanup)

it('keeps the worker badge and spoken turn status when two messages fold', () => {
  const message = foldedWorkerMailFixture()
  const sender = message.from.senders[0]!
  const worker: OrchestrationSessionWorker = {
    dispatchId: 'review-dispatch',
    taskId: 'review-task',
    runId: 'run_review',
    title: 'Review worker',
    agent: 'codex',
    state: 'working',
    activity: 'done',
    liveness: 'live',
    host: 'local',
    worktreeId: null,
    address: sender.party.address,
    paneKey: null,
    chatSessionId: sender.party.orcaSessionId,
    startedAt: 0,
    settledAt: null
  }
  const card = (activity: 'done' | 'working') => (
    <TooltipProvider>
      <NativeChatWorkersContext.Provider value={[{ ...worker, activity }]}>
        <NativeChatAgentMessageCard message={message} from={message.from} onRefolded={() => {}} />
      </NativeChatWorkersContext.Provider>
    </TooltipProvider>
  )
  const { container, rerender } = render(card('done'))

  expect(screen.getByRole('button', { name: /Review worker, Idle.*2 messages/ })).toBeDefined()
  expect(container.querySelector('.bg-emerald-500')).not.toBeNull()
  expect(container.querySelector('[data-agent-spinner]')).toBeNull()
  expect(screen.getByTestId('folded-mail-icon-stack')).toBeDefined()

  rerender(card('working'))
  expect(screen.getByRole('button', { name: /Review worker, Working.*2 messages/ })).toBeDefined()
  expect(container.querySelector('[data-agent-spinner]')).not.toBeNull()
  expect(container.querySelector('.bg-emerald-500')).toBeNull()
})
