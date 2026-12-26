// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type {
  NativeChatMessage,
  NativeChatToolCallBlock
} from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatDockedTaskList } from './NativeChatDockedTaskList'

afterEach(cleanup)

function stepMessage(id: string, callId: string, completed: boolean): NativeChatMessage {
  const call: NativeChatToolCallBlock = {
    type: 'tool-call',
    name: 'update_steps',
    callId,
    input: {
      steps: [
        { title: 'First', status: completed ? 'done' : 'in_progress' },
        { title: 'Second', status: 'pending' }
      ]
    },
    state: 'completed'
  }
  return { id, role: 'assistant', source: 'transcript', timestamp: 1, blocks: [call] }
}

it('dismisses the shown snapshot and brings back a later one', () => {
  const first = stepMessage('m1', 'call-1', false)
  const view = render(<NativeChatDockedTaskList inline messages={[first]} turnKeys={['turn-1']} />)
  expect(screen.getByText('0/2')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(screen.queryByText('Tasks')).toBeNull()

  const second = stepMessage('m2', 'call-2', true)
  view.rerender(
    <NativeChatDockedTaskList inline messages={[first, second]} turnKeys={['turn-1', 'turn-1']} />
  )
  expect(screen.getByText('1/2')).toBeTruthy()
})
