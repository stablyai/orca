// @vitest-environment happy-dom
import { useLayoutEffect } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { NativeChatMediaNotesPanel } from './NativeChatMediaNotesPanel'
import { useNativeChatNotesEditor } from './use-native-chat-notes-editor'

afterEach(cleanup)

const noop = (): void => {}

function ClosedWithReason(): React.JSX.Element {
  const editor = useNativeChatNotesEditor({
    notes: [{ id: 'n1', number: 1, text: 'Fix this', mark: { kind: 'pin', x: 0.5, y: 0.5 } }]
  })
  const { setStatus } = editor
  useLayoutEffect(
    () =>
      setStatus({
        kind: 'error',
        message: 'Message box has a command.',
        discard: noop,
        copy: noop
      }),
    [setStatus]
  )
  return (
    <NativeChatMediaNotesPanel
      editor={editor}
      timeDigits={0}
      narrow
      onHide={noop}
      onConfirmed={noop}
      onEditorClosed={noop}
    />
  )
}

it('Copy notes and Discard wrap under the reason from its left edge, never pushed to the right', () => {
  render(<ClosedWithReason />)
  const reason = screen.getByText('Message box has a command.')
  const actions = screen.getByRole('button', { name: 'Discard' }).parentElement
  // The reason keeps a usable width before the actions sit beside it; once they can't, they wrap
  // to a line of their own that starts where the reason does.
  expect(reason.className.split(' ')).toEqual(expect.arrayContaining(['grow', 'basis-40']))
  expect(actions?.className.split(' ')).not.toContain('ml-auto')
  expect(actions?.contains(screen.getByRole('button', { name: 'Copy notes' }))).toBe(true)
})
