// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { Profiler } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatToolRun } from '../../tools/runs/NativeChatToolRun'
import { NativeChatFindQueryContext } from './native-chat-find-query'

afterEach(cleanup)

const call = (callId: string, name: string, input: unknown): NativeChatBlock[] => [
  { type: 'tool-call', callId, name, input },
  { type: 'tool-result', callId, output: 'OK' }
]
const read = call('read', 'Read', { file_path: '/repo/notes.ts' })
const command = call('bash', 'Bash', {
  command: `echo ${'x'.repeat(500)} harvest`,
  description: 'Water the garden'
})

function drawRun() {
  const onRender = vi.fn()
  const run = (blocks: NativeChatBlock[]) => (
    <TooltipProvider>
      <Profiler id="run" onRender={onRender}>
        <NativeChatToolRun blocks={blocks} expandSignal={false} trailing={false} />
      </Profiler>
    </TooltipProvider>
  )
  const view = render(<NativeChatFindQueryContext value="">{null}</NativeChatFindQueryContext>)
  let drawn = run(read)
  const show = (query: string): void =>
    view.rerender(<NativeChatFindQueryContext value={query}>{drawn}</NativeChatFindQueryContext>)
  return {
    onRender,
    show,
    header: () => view.container.querySelector('[data-native-chat-tool-run-state]')?.textContent,
    setBlocks: (blocks: NativeChatBlock[], query: string) => {
      drawn = run(blocks)
      show(query)
    }
  }
}

// Perf contract (#77177): typing in Find rendered every drawn tool row, though only a command's
// row can hide text from it.
it('renders a run again for new Find text only while it is one command', () => {
  const { header, onRender, setBlocks, show } = drawRun()
  setBlocks(read, 'h')
  onRender.mockClear()
  show('ha')
  show('harvest')
  expect(onRender).toHaveBeenCalledTimes(0)

  setBlocks(command, 'harvest')
  expect(header()).toMatch(/^…x+ harvest$/)
  show('nothing here')
  expect(header()).toBe('Water the garden')
  show('harvest')
  expect(header()).toMatch(/^…x+ harvest$/)

  setBlocks([...command, ...read], 'harvest')
  expect(header()).not.toContain('harvest')
  onRender.mockClear()
  show('harves')
  expect(onRender).toHaveBeenCalledTimes(0)

  setBlocks(command, 'harves')
  expect(header()).toMatch(/^…x+ harvest$/)
})
