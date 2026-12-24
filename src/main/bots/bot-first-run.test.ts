// A new bot's first run, from the rules its Chat's turns carry to the turn end that stops them.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentJournalTypedBy } from '../../shared/agent-session/journal/agent-journal-typed-by'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '../../shared/bot-types'
import { typedByOf } from '../runtime/rpc/callers/rpc-caller-typed-by'
import { localBotHomeFilesystem } from './bot-home'
import { botFirstRun } from './bot-first-run'
import { BOT_FIRST_RUN_RULES } from './bot-preamble'
import { createBotTurnContext } from './bot-turn-context'

const CHAT = '11111111-1111-4111-8111-111111111111'

let directory = ''

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-bot-first-run-'))
  writeFileSync(join(directory, 'SOUL.md'), '# Bot\n')
  writeFileSync(join(directory, 'MEMORY.md'), '# Memory\n')
})

afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

const TEAMMATE: NonNullable<Bot['shares']>[number] = {
  kind: 'account',
  shareId: 'share-1',
  accountId: 'teammate-account',
  name: 'Synthetic teammate',
  email: 'teammate@example.test',
  addedAt: 1
}

/** Typed on a paired desktop signed in to `accountId`, as an accountless host stamps it. */
function pairedDesktop(accountId: string): AgentJournalTypedBy {
  const typedBy = typedByOf({
    caller: { kind: 'paired-device', deviceId: 'd1' },
    runtime: {
      pairedDeviceAccount: () => ({ id: accountId, name: 'Sam' }),
      getConnectorCloud: () => null
    }
  })
  if (!typedBy) {
    throw new Error('expected a typed-by stamp for a paired device')
  }
  return typedBy
}

/** Whether the rules still ride the Chat's turn once a reply to `opener` is final. */
async function rulesAfterReply(
  opener: AgentJournalMessageItem,
  turn: { state?: 'completed' | 'interrupted'; outcome?: 'success' | 'failure' } = {},
  shares?: Bot['shares']
): Promise<boolean> {
  let bot: Pick<Bot, 'firstRun' | 'chatSessionId' | 'shares'> = {
    firstRun: true,
    chatSessionId: CHAT,
    ...(shares ? { shares } : {})
  }
  const context = createBotTurnContext(
    localBotHomeFilesystem,
    botFirstRun(
      () => bot,
      async () => {
        bot = { ...bot, firstRun: undefined }
      }
    )
  )
  context.launched(
    CHAT,
    'bot-1',
    directory,
    { soul: '# Bot\n', memory: '# Memory\n' },
    true,
    { block: '', name: 'Bot', delivered: true, rebuilt: false, recorded: null },
    false
  )
  const ownerMessage: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Watch the deploys' }]
  }
  const planned = await context.plan(CHAT, ownerMessage, undefined)
  expect(planned?.text).toContain(BOT_FIRST_RUN_RULES)
  planned?.given({ instructionsRecorded: true })
  context.turnReplied?.(CHAT, 'turn-1', async () => ({
    items: [
      { itemId: 'u1', revision: 1, sequence: 1, observedAt: 1, body: opener },
      {
        itemId: 't1',
        revision: 1,
        sequence: 2,
        observedAt: 2,
        body: {
          kind: 'turn',
          turnId: 'turn-1',
          state: turn.state ?? 'completed',
          ...(turn.outcome ? { outcome: turn.outcome } : {}),
          userItemId: 'u1'
        }
      }
    ],
    openerIds: new Map()
  }))
  const next = await context.plan(CHAT, ownerMessage, undefined)
  return next?.text?.includes(BOT_FIRST_RUN_RULES) ?? false
}

const msg = (extra: Partial<AgentJournalMessageItem> = {}): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'Watch the deploys' }],
  ...extra
})

it('ends once an owner, automation, connector, mail, or teammate real turn completes', async () => {
  expect(await rulesAfterReply(msg())).toBe(false)
  expect(await rulesAfterReply(msg({ memorySource: 'automation:daily-check' }))).toBe(false)
  expect(await rulesAfterReply(msg({ origin: 'connector', memorySource: 'Slack #ops' }))).toBe(
    false
  )
  expect(
    await rulesAfterReply(msg({ from: { kind: 'agent', senders: [], orchestration: null } }))
  ).toBe(false)
  expect(
    await rulesAfterReply(msg({ typedBy: pairedDesktop(TEAMMATE.accountId) }), {}, [TEAMMATE])
  ).toBe(false)
  expect(await rulesAfterReply(msg({ typedBy: pairedDesktop('a1') }))).toBe(false)
})

it('keeps first run after kickoff, a restart continuation, a command turn, or a failed turn', async () => {
  expect(await rulesAfterReply(msg({ origin: 'bot-created' }))).toBe(true)
  expect(await rulesAfterReply(msg({ origin: 'restart-continuation' }))).toBe(true)
  expect(await rulesAfterReply(msg({ command: { name: 'compact' } }))).toBe(true)
  expect(await rulesAfterReply(msg(), { outcome: 'failure' })).toBe(true)
  expect(await rulesAfterReply(msg(), { state: 'interrupted' })).toBe(true)
})
