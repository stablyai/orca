import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatQuestionPopup } from './NativeChatQuestionPopup'

function QueuedQuestion() {
  return (
    <div className="bg-background p-3">
      <NativeChatQuestionPopup
        workspaceName="Payments · Checkout"
        sessionName="Review checkout retry behavior"
        hostName="Build server"
        total={2}
        question={{
          key: 'retry-policy:1',
          questions: [
            {
              id: 'retry-policy',
              question: 'How should checkout handle a payment request that times out?',
              multiSelect: false,
              options: [
                {
                  id: 'retry',
                  label: 'Retry once',
                  description: 'Reuse the same idempotency key to avoid duplicate charges.'
                },
                {
                  id: 'check',
                  label: 'Check the payment status',
                  description:
                    'Look up the first request before offering the customer another attempt.'
                },
                {
                  id: 'stop',
                  label: 'Ask the customer to try again'
                }
              ]
            }
          ],
          submitting: false,
          onAnswer: () => {}
        }}
        onGoToChat={() => {}}
        onLater={() => {}}
        onClose={() => {}}
      />
    </div>
  )
}

export const wide = defineFixture({ width: 384, render: () => <QueuedQuestion /> })
export const narrow = defineFixture({ width: 288, render: () => <QueuedQuestion /> })
