// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatBackgroundTaskBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatBackgroundTaskRun } from './NativeChatBackgroundTaskRun'

function renderTaskRow(block: NativeChatBackgroundTaskBlock) {
  return render(
    <TooltipProvider>
      <NativeChatBackgroundTaskRun block={block} />
    </TooltipProvider>
  )
}

describe('NativeChatBackgroundTaskRun', () => {
  afterEach(() => {
    cleanup()
  })

  it('renders a static status dot without a spinner for a working command row', () => {
    const { container } = renderTaskRow({
      type: 'background-task',
      taskId: 'cmd-1',
      parentToolUseId: 'cmd-1',
      kind: 'command',
      label: 'cd /repo && pnpm start',
      state: 'working',
      startedAt: 0
    })

    expect(screen.getByText('cd /repo && pnpm start')).toBeInTheDocument()
    expect(screen.getByText('working')).toBeInTheDocument()
    expect(container.querySelector('[data-agent-spinner]')).toBeNull()
    expect(container.querySelector('.agent-working-spinner')).toBeNull()
    expect(container.querySelector('.animate-spin')).toBeNull()
    expect(container.querySelector('.bg-agent-working')).not.toBeNull()
  })

  it('renders a static status dot without a spinner for a working subagent row', () => {
    const { container } = renderTaskRow({
      type: 'background-task',
      taskId: 'agent-1',
      parentToolUseId: 'toolu_1',
      kind: 'agent',
      label: 'Inspect build graph',
      state: 'working',
      startedAt: 0
    })

    expect(screen.getByText('Inspect build graph')).toBeInTheDocument()
    expect(screen.getByText('working')).toBeInTheDocument()
    expect(container.querySelector('[data-agent-spinner]')).toBeNull()
    expect(container.querySelector('.agent-working-spinner')).toBeNull()
    expect(container.querySelector('.animate-spin')).toBeNull()
    expect(container.querySelector('.bg-agent-working')).not.toBeNull()
  })
})
