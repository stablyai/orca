import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type {
  AgentMessageSender,
  AgentMessageSource,
  OrchestrationMailMessage
} from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { OrchestrationSessionWorker } from '../../../../../../shared/orchestration-session-workers'
import { nativeChatEventPlan } from '../../../../../../shared/native-chat/transcript/events/native-chat-event-plan'
import { NativeChatWorkersContext } from '../../native-chat-workers-context'
import { NativeChatAgentMessageCard } from './NativeChatAgentMessageCard'

type Mail = { subject: string; body: string; senderIndex?: number }

const sender = (name: string, agent: string): AgentMessageSender => ({
  party: { address: 'term_worker', terminalHandle: 'term_worker', orcaSessionId: null },
  name,
  agent,
  relation: 'worker'
})

function mailRow(
  id: string,
  timestamp: number,
  senders: readonly AgentMessageSender[],
  mail: readonly Mail[]
): NativeChatMessage & { from: AgentMessageSource } {
  let text = mail.length > 1 ? `[Orca: ${mail.length} messages, oldest first]\n\n` : ''
  const messages = mail.map(({ subject, body, senderIndex }, index): OrchestrationMailMessage => {
    text += '──── From: TERM_WORKER (term_worker) (status) ────\nSubject: '
    const at = text.length
    const bodyAt = at + subject.length + 1
    text += `${subject}\n${body}\n${'─'.repeat(60)}\n\n`
    return {
      messageId: `${id}-${index}`,
      runId: 'run_review',
      from: 'term_worker',
      ...(senderIndex === undefined ? {} : { senderIndex }),
      content: { subject: [at, at + subject.length], body: [bodyAt, bodyAt + body.length] }
    }
  })
  return {
    id,
    role: 'user',
    source: 'transcript',
    timestamp,
    blocks: [{ type: 'text', text }],
    from: {
      kind: 'agent',
      senders,
      orchestration: {
        message: 'mail-notice',
        mailbox: 'run:run_review',
        dispatchId: null,
        messages
      }
    }
  }
}

const worker: OrchestrationSessionWorker = {
  dispatchId: 'review-dispatch',
  taskId: 'review-task',
  runId: 'run_review',
  title: 'Review worker',
  agent: 'codex',
  state: 'working',
  activity: 'working',
  liveness: 'live',
  host: 'local',
  worktreeId: null,
  address: 'term_worker',
  paneKey: null,
  chatSessionId: null,
  startedAt: 0,
  settledAt: null
}

const workers = [worker]

function cards(rows: readonly (NativeChatMessage & { from: AgentMessageSource })[]) {
  const shown = nativeChatEventPlan(rows, {
    turnKeys: rows.map(() => undefined),
    workers
  })
  return (
    <NativeChatWorkersContext.Provider value={workers}>
      <div className="space-y-1 bg-chat-pane p-4">
        {shown.map((message) =>
          message.mergedInto === undefined && message.from ? (
            <NativeChatAgentMessageCard
              key={message.id}
              message={message}
              from={message.from}
              onRefolded={() => {}}
            />
          ) : null
        )}
      </div>
    </NativeChatWorkersContext.Provider>
  )
}

const openRow = (frame: HTMLElement) =>
  frame.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click()

// One worker's single message, then two that arrived together: the folded row holds all three.
export const mergedEarlierMail = defineFixture({
  width: 560,
  render: () => {
    const from = [sender('Review worker', 'codex')]
    return cards([
      mailRow('first', 1_800_000_000_000, from, [
        { subject: 'Found the failing test', body: 'share-dialog.test.tsx times out on CI.' }
      ]),
      mailRow('burst', 1_800_000_060_000, from, [
        { subject: 'Fix pushed', body: 'The dialog now closes its stream.' },
        { subject: 'CI is green', body: 'All 45 checks passed.' }
      ])
    ])
  },
  interact: openRow
})

// One terminal that sent for two Dispatches: two senders share its address.
export const reusedTerminal = defineFixture({
  width: 560,
  render: () =>
    cards([
      mailRow(
        'reused',
        1_800_000_000_000,
        [sender('Docs worker', 'claude'), sender('Tests worker', 'codex')],
        [
          { subject: 'Docs are ready', body: 'The guide is published.', senderIndex: 0 },
          { subject: 'Tests are passing', body: 'All suites passed.', senderIndex: 1 }
        ]
      )
    ]),
  interact: openRow
})
