// #56953: in double quotes the shell runs any `...` or $(...) in a fact, comment or reply before
// orca sees it. The commands checked here put the text an agent fills in inside single quotes.
import { describe, expect, it } from 'vitest'
import type { MessageRow } from '../../runtime/orchestration/db/orchestration-records'
import { formatMessageBanner } from '../../runtime/orchestration/mailbox/formatting/message-formatting'
import { formatOrchestrationCheckText } from '../../../shared/orchestration/mailbox/orchestration-check-output'
import type { ReportFollowUpAction } from '../../../shared/orchestration/mailbox/orchestration-report-follow-up'
import { BOT_ROSTER_COMMANDS } from '../../../shared/bot-roster'
import { makeTestBot } from '../core/bot.test-fixture'
import { generatedBotHomeFiles } from '../workspaces/bot-home'
import { WAKING_PLACE_REFUSAL } from '../access/bot-owner-writes'
import { botRulesBlock } from './bot-preamble'
import { botRequestView, type BotRequestRecord } from '../requests/bot-request-view'
import { unansweredQuestionNoteText } from './bot-unanswered-question-note'

// A flag value in double quotes holding a placeholder (`<words>` or `...`) the agent fills in.
const FREE_TEXT_IN_DOUBLE_QUOTES = /--[a-z-]+ "[^"\n]*(?:<[^>"\n]*>|\.\.\.)[^"\n]*"/

const mail: MessageRow = {
  id: 'msg_1',
  run_id: 'run_1',
  from_handle: 'orca_session_id:22222222-2222-4222-8222-222222222222',
  to_handle: 'orca_session_id:11111111-1111-4111-8111-111111111111',
  subject: 'Which branch?',
  body: 'Which branch has the fix?',
  type: 'question',
  priority: 'normal',
  thread_id: null,
  payload: null,
  read: 0,
  sequence: 1,
  created_at: '2026-11-21T00:00:00.000Z',
  delivered_at: null,
  sender_pane_key: null,
  whole_offer_operation_id: null,
  delivery_contract: 'current_delivery'
}

const request = (overrides: Partial<BotRequestRecord>): BotRequestRecord => ({
  fromBotId: 'scout',
  fromBotName: 'Scout',
  toBotId: 'helper',
  toBotName: 'Helper',
  purpose: 'question',
  depth: 1,
  askers: [{ kind: 'owner' }],
  request: null,
  conversation: null,
  ...overrides
})

// A handoff asked in a Slack channel is answered in its thread: the view shows `slack post` too.
const slackHandoff = request({
  purpose: 'handoff',
  askers: [
    {
      kind: 'person',
      source: 'slack',
      userId: 'U1',
      workspaceId: 'T1',
      role: 'member',
      placeKind: 'public_channel'
    }
  ],
  conversation: { source: 'slack', externalId: 'T1:C1:1700000000.000100:B1' }
})

describe('commands shown to a bot', () => {
  it('put the text the agent fills in inside single quotes', () => {
    const followUps: ReportFollowUpAction[] = [
      { kind: 'send', dispatchId: 'ctx_1', active: false },
      { kind: 'worker_start_on', server: 'm4air' },
      { kind: 'mail_sender', to: 'bot:Scout', chat: 'chat-1' },
      { kind: 'mail_sender', to: 'bot:Scout' }
    ]
    const workerQuestion: MessageRow = {
      ...mail,
      id: 'msg_wq1',
      from_handle: 'dispatch:ctx_1',
      to_handle: 'run:run_1'
    }
    const told = [
      ...generatedBotHomeFiles(makeTestBot()).map((file) => file.text),
      botRulesBlock('claude'),
      unansweredQuestionNoteText(),
      WAKING_PLACE_REFUSAL,
      ...BOT_ROSTER_COMMANDS,
      formatMessageBanner(mail),
      formatMessageBanner(workerQuestion),
      formatOrchestrationCheckText({ messages: [mail], count: 1 }, mail.to_handle),
      ...followUps.map((followUp) => formatMessageBanner(mail, { followUp })),
      ...Object.values(botRequestView(request({}), 'msg_1', 'orca_session_id:scout')),
      ...Object.values(botRequestView(slackHandoff, 'msg_2', 'orca_session_id:scout'))
    ].join('\n')

    expect(told).toContain("bot memory forget --fact '<its words>'")
    expect(told).toContain(
      "[Hold while asking the user: orca orchestration send --to dispatch:ctx_1 --thread-id msg_wq1 --subject 'Asking the user' --body '...']"
    )
    expect(told).not.toMatch(FREE_TEXT_IN_DOUBLE_QUOTES)
  })
})
