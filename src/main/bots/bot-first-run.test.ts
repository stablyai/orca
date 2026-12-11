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

/** Whether the rules still ride the Chat's turn after one opened by `typedBy` ends. */
async function rulesAfterTurnBy(typedBy: AgentJournalTypedBy): Promise<boolean> {
  let bot: Pick<Bot, 'firstRun' | 'chatSessionId' | 'shares'> = {
    firstRun: true,
    chatSessionId: CHAT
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
  const message: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Watch the deploys' }],
    typedBy
  }
  expect((await context.plan(CHAT, message, undefined))?.text).toContain(BOT_FIRST_RUN_RULES)
  context.turnEnded?.(CHAT, 'turn-1', async () => ({
    items: [
      { itemId: 'u1', revision: 1, sequence: 1, observedAt: 1, body: message },
      {
        itemId: 't1',
        revision: 1,
        sequence: 2,
        observedAt: 2,
        body: { kind: 'turn', turnId: 'turn-1', state: 'completed', userItemId: 'u1' }
      }
    ],
    openerIds: new Map()
  }))
  const next = await context.plan(CHAT, message, undefined)
  return next?.text?.includes(BOT_FIRST_RUN_RULES) ?? false
}

// #64658: a WSL, SSH or `orca serve` host has no account to compare its paired desktop's with, so the
// rules rode every message of the owner's for hours.
it('ends on a host with no account of its own', async () => {
  const desktop = typedByOf({
    caller: { kind: 'paired-device', deviceId: 'd1' },
    runtime: {
      pairedDeviceAccount: () => ({ id: 'a1', name: 'Sam' }),
      getConnectorCloud: () => null
    }
  })
  if (!desktop) {
    throw new Error('expected a typed-by stamp for a paired device')
  }
  expect(await rulesAfterTurnBy(desktop)).toBe(false)
})
