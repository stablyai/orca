// #56953: in double quotes the shell runs any `...` or $(...) in a fact, comment or reply before
// orca sees it. The commands checked here put the text an agent fills in inside single quotes.
import { BOT_CODE_WORK, BOT_QUESTIONS } from '#shared/bots/settings/bot-work-choices'
import { botGuideNote, botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import { botItemEventId } from '#shared/bots/items/bot-items'
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { MessageRow } from '../../runtime/orchestration/db/orchestration-records'
import { formatMessageBanner } from '../../runtime/orchestration/mailbox/formatting/message-formatting'
import { formatOrchestrationCheckText } from '../../../shared/orchestration/mailbox/orchestration-check-output'
import type { ReportFollowUpAction } from '../../../shared/orchestration/mailbox/orchestration-report-follow-up'
import { botRosterCommands } from '../../../shared/bot-roster'
import { makeTestBot } from '../core/bot.test-fixture'
import { generatedBotHomeFiles } from '../workspaces/bot-home'
import { WAKING_PLACE_REFUSAL } from '../access/bot-owner-writes'
import { botRulesBlock } from './bot-preamble'
import { automationDeadlinePrompt } from '../../automations/automation-event-prompt'
import { botIdleItemsNote } from '../items/bot-idle-items-note'
import { botItemChangeMail } from '../items/bot-items-mail-text'
import type { BotItemRecord } from '../items/bot-items-schema'
import { botRequestView, type BotRequestRecord } from '../requests/bot-request-view'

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

const EVERY_WAY = BOT_CODE_WORK.flatMap((codeWork) =>
  BOT_QUESTIONS.map((questions) => ({ codeWork, questions }))
)

describe('commands shown to a bot', () => {
  it.each(BOT_CODE_WORK)(
    'points %s bots to the on-demand automations guide instead of inlining watch-pr prompts',
    (codeWork) => {
      const choices = { codeWork, questions: 'needs-you' } as const
      const preamble = botRulesBlock('claude', { name: 'Scout', slack: null, choices })
      const guide = readFileSync(
        join(__dirname, '../../../cli/skills/guides/orca-cli/references/automations.md'),
        'utf8'
      )

      expect(preamble).toContain(
        'Before watching a PR, open `orca skills get orca-cli --reference automations` for the `watch-pr` command and signed-off 2-attempt prompt.'
      )
      expect(preamble).not.toContain('Pull request <owner/repo#n>')
      expect(guide).toContain('worker dispatch:<id>')
      expect(guide).toContain('worked on in <its full folder path>')
      if (codeWork === 'self') {
        expect(botGuideNote(choices, ['orca-cli', 'orca-cli/automations'])).toContain(
          'self-owned `watch-pr` command and prompt'
        )
      }
    }
  )

  it.each(EVERY_WAY)('put the text the agent fills in inside single quotes: %j', (choices) => {
    const { codeWork, questions } = botWorkChoiceTexts(choices)
    const followUps: ReportFollowUpAction[] = [
      { kind: 'send', dispatchId: 'ctx_1', active: false },
      { kind: 'worker_start_on', server: 'm4air' },
      { kind: 'mail_sender', to: 'bot:Scout', chat: 'chat-1' },
      { kind: 'mail_sender', to: 'bot:Scout' }
    ]
    const told = [
      ...generatedBotHomeFiles(makeTestBot()).map((file) => file.text),
      botRulesBlock('claude', { name: 'Scout', slack: null, choices }),
      questions.unanswered('orca'),
      ...Object.values({ ...codeWork.guideNotes, ...questions.guideNotes }),
      WAKING_PLACE_REFUSAL,
      botRosterCommands({ questions }),
      formatMessageBanner(mail),
      formatOrchestrationCheckText({ messages: [mail], count: 1 }, mail.to_handle),
      ...followUps.map((followUp) => formatMessageBanner(mail, { followUp })),
      ...Object.values(botRequestView(request({}), 'msg_1', 'orca_session_id:scout')),
      ...Object.values(botRequestView(slackHandoff, 'msg_2', 'orca_session_id:scout'))
    ].join('\n')

    expect(told).toContain("bot memory forget --fact '<its words>'")
    expect(told).not.toMatch(FREE_TEXT_IN_DOUBLE_QUOTES)
  })
})

const ITEM_OR_WORKER_COMMAND = /\bitem add\b|--status needs-you|\bworker-start\b/g

it.each(['claude', 'codex', 'antigravity'] as const)(
  'names no item or worker command to a %s bot that codes itself and asks in chat',
  (agent) => {
    const choices = { codeWork: 'self', questions: 'chat' } as const
    const { codeWork, questions } = botWorkChoiceTexts(choices)
    const idle = { chatId: 'chat', number: 1, uid: 'item', key: 'event', since: 1 }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mail reads only these fields
    const item = { uid: 'item', number: 1, title: 'Ship it', ownerBotId: 'scout' } as BotItemRecord
    const data = { text: 'Now? → Yes', answers: botItemEventId(1), skipped: ['Where?'] }
    const actor = { kind: 'owner' } as const
    const event = { id: 2, itemUid: 'item', kind: 'commented', actor, data, createdAt: 1 }
    const told: Record<string, string | null> = {
      home: JSON.stringify(generatedBotHomeFiles(makeTestBot({ agent }))),
      rules: botRulesBlock(agent, { name: 'Scout', slack: null, choices }),
      roster: botRosterCommands({ questions }),
      unanswered: questions.unanswered('orca'),
      idleItem: botIdleItemsNote(new Map(), 'chat', [idle], (id) => id, null, questions.askOwner)!
        .text,
      itemAnswered: botItemChangeMail([{ event, item }], { questions })!.body,
      itemReceipt: questions.needsYouTip,
      workerRunning: codeWork.knownWorker('send', true),
      workerFinished: codeWork.knownWorker('send', false),
      linkedSkills: codeWork.linkedSkills,
      expiredWait: automationDeadlinePrompt('Look.', 1, true, true, questions.expiredWait)
    }
    const guides = join(__dirname, '../../../cli/skills/guides')
    for (const file of globSync('**/*.md', { cwd: guides })) {
      const topic = file.replaceAll('\\', '/').replace('/references/', '/').replace(/\.md$/, '')
      // One whose first line says how this bot works may name them.
      const [guide = topic, reference] = topic.split('/')
      const noted = botGuideNote(choices, reference ? [guide, `${guide}/${reference}`] : [guide])
      told[topic] = noted ? null : readFileSync(join(guides, file), 'utf8')
    }
    const named = Object.entries(told).map(([k, v]) => [k, v?.match(ITEM_OR_WORKER_COMMAND)])
    expect(named.filter(([, commands]) => commands)).toEqual([
      ['rules', ['worker-start']], // when the owner asks, or for a project on another computer
      ['idleItem', ['worker-start']], // links an agent that already runs
      ['orca-cli/takeover', ['worker-start', 'worker-start']] // says itself for whom it is
    ])
  }
)
