// Live parity report: known desktop connector conformance gaps on today's main.
// Every entry must fail today; once a step fixes it, CI fails with "remove me" until deleted here.
import type { KnownGap } from './contract'

export const KNOWN_GAPS: readonly KnownGap[] = [
  // Feishu/Lark (8 known gaps)
  {
    adapter: 'lark',
    scenario: 'admission.bot-relay-cap',
    issue: '#67844 / #67845 (item 1235, step 11)',
    summary: 'Feishu drops bot senders and lacks the group bot-read scope and 6-turn relay cap.'
  },
  {
    adapter: 'lark',
    scenario: 'prompts.survives-restart',
    issue: 'item 1235 (step 9, matrix row 11)',
    summary: 'Feishu keeps open prompt cards only in memory and ignores restart snapshots.'
  },
  {
    adapter: 'lark',
    scenario: 'commands.slash-stop',
    issue: '#68036 (item 1235, step 8)',
    summary: 'Feishu forwards /stop to the agent instead of cancelling the active turn.'
  },
  {
    adapter: 'lark',
    scenario: 'commands.stop-word',
    issue: '#68036 (item 1235, step 8)',
    summary: 'Feishu forwards plain "stop" to the agent instead of cancelling the active turn.'
  },
  {
    adapter: 'lark',
    scenario: 'commands.slash-help',
    issue: '#68036 (item 1235, step 8)',
    summary: 'Feishu forwards /help to the agent instead of replying with command help.'
  },
  {
    adapter: 'lark',
    scenario: 'commands.slash-status',
    issue: '#68036 (item 1235, step 8)',
    summary: 'Feishu forwards /status to the agent instead of replying with bot status.'
  },
  {
    adapter: 'lark',
    scenario: 'commands.slash-new',
    issue: '#68036 (item 1235, step 8)',
    summary: 'Feishu forwards /new to the agent instead of starting a fresh conversation.'
  },
  {
    adapter: 'lark',
    scenario: 'health.second-consumer-conflict',
    issue: '#69354 (item 1235, step 10)',
    // Driver maps wsState === 'conflict', but Feishu's WS has no server 409; step 10 adds the history-vs-WS conflict detector.
    summary: 'Feishu does not detect or report health conflict when another client takes events.'
  },

  // Telegram (7 known gaps)
  {
    adapter: 'telegram',
    scenario: 'admission.teammate-context',
    issue: 'item 1235 (step 3, matrix row 5)',
    summary: 'Telegram buffers teammate context only in forum topics, not in group reply chains.'
  },
  {
    adapter: 'telegram',
    scenario: 'prompts.survives-restart',
    issue: 'item 1235 (step 9, matrix row 11)',
    summary: 'Telegram keeps open prompt cards only in memory and ignores restart snapshots.'
  },
  {
    adapter: 'telegram',
    scenario: 'commands.slash-stop',
    issue: '#68036 (item 1235, step 8)',
    summary: 'Telegram forwards /stop to the agent instead of cancelling the active turn.'
  },
  {
    adapter: 'telegram',
    scenario: 'commands.stop-word',
    issue: '#68036 (item 1235, step 8)',
    summary: 'Telegram forwards plain "stop" to the agent instead of cancelling the active turn.'
  },
  {
    adapter: 'telegram',
    scenario: 'commands.slash-help',
    issue: '#68036 (item 1235, step 8)',
    summary: 'Telegram forwards /help to the agent instead of replying with command help.'
  },
  {
    adapter: 'telegram',
    scenario: 'commands.slash-status',
    issue: '#68036 (item 1235, step 8)',
    summary: 'Telegram forwards /status to the agent instead of replying with bot status.'
  },
  {
    adapter: 'telegram',
    scenario: 'commands.slash-new',
    issue: '#68036 (item 1235, step 8)',
    summary: 'Telegram forwards /new to the agent instead of starting a fresh conversation.'
  },

  // iMessage (12 known gaps)
  {
    adapter: 'imessage',
    scenario: 'admission.member-dm',
    issue: 'item 1235 (step 3, matrix row 6)',
    summary: 'iMessage admits only the owner and ignores invited bot members.'
  },
  {
    adapter: 'imessage',
    scenario: 'admission.stranger-notice-cooldown',
    issue: 'item 1235 (step 3, matrix row 8)',
    summary: 'iMessage drops unauthorized senders silently without sending a not-allowed notice.'
  },
  {
    adapter: 'imessage',
    scenario: 'prompts.stale-answer-drops-prompt',
    issue: 'item 1235 (step 9, matrix row 10)',
    summary:
      'iMessage treats prompt_not_pending as retryable instead of dropping the stale typed-code prompt.'
  },
  {
    adapter: 'imessage',
    scenario: 'prompts.survives-restart',
    issue: 'item 1235 (step 9, matrix row 11)',
    summary:
      'iMessage keeps the active typed-code prompt only in memory and loses it across restart.'
  },
  {
    adapter: 'imessage',
    scenario: 'delivery.long-answer-splits-or-attaches',
    issue: 'item 1235 (step 5, matrix row 34)',
    summary:
      'iMessage clips replies over 4,096 bytes instead of splitting or attaching the full reply.'
  },
  {
    adapter: 'imessage',
    scenario: 'commands.slash-stop',
    issue: '#68036 (item 1235, step 8)',
    summary: 'iMessage recognizes plain "stop" but forwards /stop to the agent.'
  },
  {
    adapter: 'imessage',
    scenario: 'commands.slash-help',
    issue: '#68036 (item 1235, step 8)',
    summary: 'iMessage forwards /help to the agent instead of replying with command help.'
  },
  {
    adapter: 'imessage',
    scenario: 'commands.slash-status',
    issue: '#68036 (item 1235, step 8)',
    summary: 'iMessage forwards /status to the agent instead of replying with bot status.'
  },
  {
    adapter: 'imessage',
    scenario: 'commands.slash-new',
    issue: '#68036 (item 1235, step 8)',
    summary: 'iMessage forwards /new to the agent instead of starting a fresh conversation.'
  },
  {
    adapter: 'imessage',
    scenario: 'files.image-in-attached',
    issue: 'item 1235 (matrix row 23)',
    summary:
      'iMessage filters out rows with attachments in chat-db-reader instead of attaching inbound images.'
  },
  {
    adapter: 'imessage',
    scenario: 'files.oversized-file-notice',
    issue: 'item 1235 (matrix row 23)',
    summary: 'iMessage skips attachment messages silently instead of noticing oversized files.'
  },
  {
    adapter: 'imessage',
    scenario: 'files.text-not-blocked-by-slow-download',
    issue: 'item 1235 (matrix row 23)',
    summary:
      'iMessage does not download inbound attachments yet, so slow-download isolation is not implemented.'
  }
]
