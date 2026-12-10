import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { orchestrationMailFixture } from '../../../../../../shared/agent-session/orchestration-mail.test-fixture'
import { MessageRow } from './NativeChatMessageRow'

// Mocked reports only: Retry resolves after a moment as an older host's "nothing retried".
const retry = (): Promise<boolean> =>
  new Promise((resolve) => setTimeout(() => resolve(false), 1_500))

function waitingReports(bodies: readonly string[]) {
  return (
    <div className="native-chat-appearance space-y-4 bg-chat-pane p-4">
      {bodies.map((body, index) => (
        <MessageRow
          key={body}
          message={{ ...orchestrationMailFixture({ body }), id: `report-${index}` }}
          expandSignal={false}
          onScrollMessageToTop={() => {}}
          deliveryNotice={{
            waiting: true,
            text: 'Not delivered. Codex is open elsewhere.',
            blockedMail: { key: `report-${index}`, retry }
          }}
        />
      ))}
    </div>
  )
}

export const oneReport = defineFixture({
  width: 480,
  render: () => waitingReports(['Parser review finished; two follow-ups noted.'])
})

export const reportsInARow = defineFixture({
  width: 480,
  render: () =>
    waitingReports(['Parser review finished.', 'Lint pass done.', 'Docs updated for the parser.'])
})

export const narrow = defineFixture({
  width: 260,
  render: () => waitingReports(['Parser review finished.'])
})
