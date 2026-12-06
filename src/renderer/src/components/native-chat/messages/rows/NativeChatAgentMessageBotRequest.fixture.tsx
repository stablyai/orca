import { defineFixture } from '../../../../component-fixtures/component-fixture'
import {
  BOT_REQUEST_FIXTURE_CHAT,
  botRequestMailFixture
} from '../../../../../../shared/agent-session/bot-request-mail.test-fixture'
import { NativeChatVisualOwnerContext } from '../../media/visuals/native-chat-visual-owner'
import { NativeChatAgentMessageCard } from './NativeChatAgentMessageCard'
import { botRequestMail } from '../../../../../../shared/agent-session/view/messages/bot-request-mail'
import { rememberBotRequestMailReading } from './use-bot-request-mail'

// Another bot's question and handoff, which this chat's host holds for it, read without Orca's notes;
// one the host doesn't hold for this chat and an FYI read as they always have.
const botRequestOwner = {
  target: { kind: 'local' as const },
  sessionId: BOT_REQUEST_FIXTURE_CHAT,
  worktreeId: 'bot-request-fixture'
}
const botRequests = [
  botRequestMailFixture({ messageId: 'msg_question' }),
  botRequestMailFixture({
    purpose: 'handoff',
    messageId: 'msg_handoff',
    subject: 'Finish the 2.14 install page',
    body: 'The Linux steps are drafted; check them and publish.'
  }),
  botRequestMailFixture({ messageId: 'msg_unconfirmed' }),
  botRequestMailFixture({
    purpose: 'status',
    messageId: 'msg_status',
    subject: 'Docs build is green'
  })
]
// The host's answer for each: admitted as a request, and not.
for (const message of botRequests) {
  const request = botRequestMail(message.blocks, message.from)
  if (request) {
    rememberBotRequestMailReading(botRequestOwner.target, BOT_REQUEST_FIXTURE_CHAT, request, {
      admitted: request.messageId !== 'msg_unconfirmed'
    })
  }
}
const shown = {
  render: () => (
    <NativeChatVisualOwnerContext.Provider value={botRequestOwner}>
      <div className="space-y-4 bg-chat-pane p-4">
        {botRequests.map((message) => (
          <NativeChatAgentMessageCard
            key={message.id}
            message={message}
            from={message.from}
            onRefolded={() => {}}
          />
        ))}
      </div>
    </NativeChatVisualOwnerContext.Provider>
  ),
  interact: (frame: HTMLElement) => {
    for (const button of frame.querySelectorAll('button')) {
      if (button.getAttribute('aria-expanded') === 'false') {
        button.click()
      }
    }
  }
}
export const questionAndHandoff = defineFixture({ width: 720, ...shown })
// The narrowest chat: each line under a request stays one line.
export const narrow = defineFixture({ width: 280, ...shown })
