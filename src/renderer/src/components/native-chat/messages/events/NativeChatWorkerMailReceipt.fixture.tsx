import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatWorkerMailReceipt } from './NativeChatWorkerMailReceipt'

const card = {
  recipient: 'Parser review',
  type: 'reply',
  subject: 'Re: Question',
  body: 'Proceed with the fix.\nKeep the existing compatibility check and report any failures.'
}

function Receipt(): React.JSX.Element {
  return (
    <div className="bg-chat-pane p-4">
      <NativeChatWorkerMailReceipt card={card} cardId="example" timestamp={null} />
    </div>
  )
}

export const compact = defineFixture({ width: 340, render: () => <Receipt /> })
export const expanded = defineFixture({
  width: 600,
  render: () => <Receipt />,
  interact: (frame) => frame.querySelector<HTMLButtonElement>('button')?.click()
})

export const subjectOnly = defineFixture({
  width: 600,
  render: () => (
    <div className="bg-chat-pane p-4">
      <NativeChatWorkerMailReceipt
        card={{
          recipient: 'Parser review',
          type: 'status',
          subject:
            'Review the parser, confirm the compatibility check, inspect the error handling, and report any failures. Include the results from the remote worker and describe anything that needs a follow-up before the work is complete.',
          body: ''
        }}
        cardId="subject-only"
        timestamp={null}
      />
    </div>
  ),
  interact: (frame) => frame.querySelector<HTMLButtonElement>('button')?.click()
})
