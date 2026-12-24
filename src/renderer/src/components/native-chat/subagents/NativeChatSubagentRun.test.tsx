// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatSubagentGroupBlock } from '../../../../../shared/native-chat/native-chat-types'
import { NativeChatSubagentHead } from './NativeChatSubagentHead'
import { NativeChatSubagentRun } from './NativeChatSubagentRun'

function expectStaticWorkingDot(container: HTMLElement) {
  expect(container.querySelector('[data-agent-spinner]')).toBeNull()
  expect(container.querySelector('.agent-working-spinner')).toBeNull()
  expect(container.querySelector('.animate-spin')).toBeNull()
  expect(container.querySelector('.bg-agent-working')).not.toBeNull()
}

describe('NativeChatSubagentRun', () => {
  afterEach(() => {
    cleanup()
  })

  it('renders a static working dot without a spinner for a single running subagent row', () => {
    const block: NativeChatSubagentGroupBlock = {
      type: 'subagent-group',
      groupId: 'turn-1',
      agents: [
        {
          id: 'a1',
          label: 'Audit auth flow',
          state: 'working',
          startedAt: 0
        }
      ]
    }
    const { container } = render(
      <TooltipProvider>
        <NativeChatSubagentRun block={block} />
      </TooltipProvider>
    )

    expect(screen.getByText('Audit auth flow')).toBeInTheDocument()
    expectStaticWorkingDot(container)
  })

  it('renders a static working dot without a spinner for a running subagent group summary row', () => {
    const block: NativeChatSubagentGroupBlock = {
      type: 'subagent-group',
      groupId: 'turn-2',
      agents: [
        { id: 'a1', label: 'Audit auth flow', state: 'working', startedAt: 0 },
        { id: 'a2', label: 'Fix flaky login test', state: 'working', startedAt: 0 }
      ]
    }
    const { container } = render(
      <TooltipProvider>
        <NativeChatSubagentRun block={block} />
      </TooltipProvider>
    )

    expectStaticWorkingDot(container)
  })

  it('renders a static working dot without a spinner for NativeChatSubagentHead', () => {
    const { container } = render(
      <TooltipProvider>
        <NativeChatSubagentHead
          agentId="a1"
          entry={{ id: 'a1', label: 'Audit auth flow', state: 'working' }}
        />
      </TooltipProvider>
    )

    expect(screen.getByText('Audit auth flow')).toBeInTheDocument()
    expectStaticWorkingDot(container)
  })
})
