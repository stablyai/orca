import { defineFixture } from '@/component-fixtures/component-fixture'
import { expectElementWraps } from '@/component-fixtures/expect-element-wraps'
import { RightPanelCommentComposer } from './right-panel-comment-composer'

// A failed submit reports the raw error, which can quote an unbroken runtime socket path.
const LONG_ERROR =
  'Error invoking remote method "github:addIssueComment": /home/dev/.orca/runtime/69f0c1a2b3d4e5f60718293a4b5c6d7e8f90a1b2/orcad-state.server.sock: connect ECONNREFUSED'

export const longSubmitError = defineFixture({
  width: 300,
  render: () => (
    <RightPanelCommentComposer
      draftKey="fixture"
      placeholder="Add a PR comment"
      submitLabel="Send"
      onSubmit={async () => ({ ok: false, error: LONG_ERROR })}
    />
  ),
  interact: async (frame) => {
    const textarea = frame.querySelector<HTMLTextAreaElement>('textarea')
    const send = frame.querySelector<HTMLButtonElement>('button[aria-label="Send"]')
    if (!textarea || !send) {
      throw new Error('The comment composer must render its body and send button')
    }
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    setValue?.call(textarea, 'Retry the comment')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((resolve) => requestAnimationFrame(resolve))
    send.click()
    await expectElementWraps(
      () => frame.querySelector('div.text-destructive'),
      'Comment submit error'
    )
  }
})
