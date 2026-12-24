// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatSubagentEntry } from '../../../../../shared/native-chat/native-chat-types'
import { NativeChatWaitingAgent } from './native-chat-subagent-sheet-context'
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

  const run = (
    agents: NativeChatSubagentEntry[],
    waiting?: string,
    onOpen?: (id: string) => void
  ) =>
    render(
      <NativeChatWaitingAgent value={waiting}>
        <NativeChatSubagentRun
          block={{ type: 'subagent-group', groupId: 'turn-1', agents }}
          onOpenSubagent={onOpen}
        />
      </NativeChatWaitingAgent>
    )

  it('keeps a failed or waiting subagent readable while its row or its group is closed', () => {
    const working: NativeChatSubagentEntry = {
      id: 'a1',
      label: 'github',
      state: 'working',
      tokens: 1
    }
    const failed: NativeChatSubagentEntry = { id: 'a2', label: 'docs', state: 'failed', tokens: 1 }

    run([working], 'a1')
    expect(screen.getByRole('button', { expanded: false })).toHaveTextContent(
      'Subagent github Needs you'
    )
    cleanup()

    run([failed])
    expect(screen.getByText('Failed')).toHaveClass('text-destructive')
    cleanup()

    run([working, failed], 'a1')
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.getByText('1 failed')).toHaveClass('text-destructive')
    expect(screen.getByText('Needs you')).toBeInTheDocument()
  })

  it('reaches the subagent from its details, or from the row itself when it has none', () => {
    const opened: string[] = []
    const open = (id: string) => opened.push(id)

    run([{ id: 'bare', label: 'subagent', state: 'working' }], undefined, open)
    const bare = screen.getByRole('button', { name: /^Subagent\s*Working$/ })
    expect(bare).not.toHaveAttribute('aria-expanded')
    fireEvent.click(bare)
    cleanup()

    run([{ id: 'done', label: 'docs', state: 'completed', tokens: 1 }], undefined, open)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    fireEvent.click(screen.getByRole('button', { name: 'Open docs' }))
    expect(opened).toEqual(['bare', 'done'])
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
