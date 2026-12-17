// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatToolRun } from './NativeChatToolRun'
import type { NativeChatTimedToolCallBlock } from '../../../../../../shared/native-chat/native-chat-types'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(10_000)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function openRun(call: NativeChatTimedToolCallBlock): { header: string; row: string } {
  const { container } = render(
    <TooltipProvider>
      <NativeChatToolRun blocks={[call]} expandSignal activeTurnIsWorking trailing />
    </TooltipProvider>
  )
  container.querySelectorAll('.sr-only').forEach((hidden) => hidden.remove())
  const buttons = [...container.querySelectorAll('button')]
  return { header: buttons[0]!.textContent!, row: buttons.at(-1)!.textContent! }
}

const running = { type: 'tool-call', state: 'running', startedAt: 6_000 } as const

// The open run's running row names its own call, never the run's count sentence.
it.each([
  [
    { ...running, callId: 'r', name: 'Read', input: { file_path: '/repo/notes.log' } },
    'Reading 1 file',
    'Reading notes.log · 4s'
  ],
  [
    { ...running, callId: 'b', name: 'Bash', input: { command: 'npm test' } },
    'Running 1 command',
    'Running npm test · 4s'
  ]
])('names the running call on its own row', (call, header, row) => {
  const shown = openRun(call)
  expect(shown.header).toBe(header)
  expect(shown.row).toBe(row)
})
