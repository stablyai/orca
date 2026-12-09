import { defineFixture } from '../../component-fixtures/component-fixture'
import { PendingCreationQueuedMessages } from './PendingCreationQueuedMessages'

function frame(locked: boolean) {
  return defineFixture({
    width: 560,
    render: () => (
      <div className="native-chat-appearance bg-chat-pane pb-3">
        <PendingCreationQueuedMessages
          creationId="creation-1"
          locked={locked}
          messages={[
            { id: 'a', text: 'only use fable for review. no other council review' },
            {
              id: 'b',
              text: 'also attach a screenshot of the fixed dialog once the tests pass, and keep the PR description short',
              attachments: [{ id: 'image-1', path: '/tmp/dialog.png' }]
            }
          ]}
        />
      </div>
    )
  })
}

export const queued = frame(false)

export const handedOff = frame(true)
