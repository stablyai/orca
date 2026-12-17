// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { NativeChatBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatRunThinkingContext } from '../../conversation/slots/use-native-chat-shown-live-line'
import { NativeChatToolRun } from './NativeChatToolRun'

afterEach(cleanup)

const blocks: NativeChatBlock[] = [
  {
    type: 'tool-call',
    name: 'Bash',
    input: { command: 'echo first' },
    callId: 'c1',
    state: 'completed'
  },
  { type: 'tool-result', output: 'first', callId: 'c1' }
]

it('puts a quiet run’s done mark after its sentence and Thinking last', () => {
  const { container } = render(
    <NativeChatRunThinkingContext value>
      <NativeChatToolRun
        blocks={blocks}
        expandSignal={false}
        activeTurnIsWorking
        trailing
        followsProse={false}
      />
    </NativeChatRunThinkingContext>
  )
  const header = container.querySelector('[data-native-chat-tool-run-state]')!
  const sentence = [...header.querySelectorAll('span')].find((s) => s.textContent === 'echo first')
  const check = header.querySelector('svg.lucide-check')
  const thinking = [...header.querySelectorAll('span')].find((s) => s.textContent === 'Thinking')
  expect(header.textContent).toBe('echo first · Thinking')
  expect(sentence!.compareDocumentPosition(check!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(check!.compareDocumentPosition(thinking!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})
