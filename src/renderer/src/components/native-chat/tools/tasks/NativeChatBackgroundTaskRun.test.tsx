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

    expect(screen.getByText('pnpm start')).toHaveAttribute('title', 'cd /repo && pnpm start')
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

  it('reads a reported failure as one line: the command it ran and its exit code', () => {
    const command = 'cd /repo/mobile && CI=1 pnpm start --port 8082 > /tmp/metro.log 2>&1'
    const { container } = renderTaskRow({
      type: 'background-task',
      taskId: 'bg-7',
      parentToolUseId: 'toolu_7',
      kind: 'command',
      label: command,
      state: 'blocked',
      startedAt: 0,
      settledAt: 0,
      summary: `Background command "${command}" failed with exit code 1`,
      outputFile: '/tmp/tasks/bg-7.output'
    })

    expect(screen.getByText('pnpm start --port 8082 > /tmp/metro.log 2>&1')).toHaveAttribute(
      'title',
      command
    )
    expect(screen.getByText('exit 1')).toHaveClass('text-destructive')
    expect(container).not.toHaveTextContent('failed with exit code')
    expect(container).not.toHaveTextContent('/tmp/tasks/bg-7.output')
    expect(screen.getByRole('button')).toHaveAttribute('aria-expanded', 'false')
  })
})
