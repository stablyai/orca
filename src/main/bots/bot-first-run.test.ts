// A new bot's first run, from the rules its Chat's turns carry to the turn end that stops them.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

/** Whether the rules still ride the Chat's turn once the reply of one opened by `typedBy` is final.
 *  Its end is never told: a worker it started still holds it. */
async function rulesAfterReplyBy(
  typedBy: AgentJournalTypedBy | undefined,
  shares?: Bot['shares'],
  snapshot = false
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
  if (snapshot) {
    context.snapshotLaunched?.(CHAT, 'bot-1')
  } else {
    context.launched(
      CHAT,
      'bot-1',
      directory,
      { soul: '# Bot\n', memory: '# Memory\n' },
      true,
      { block: '', name: 'Bot', delivered: true, rebuilt: false, recorded: null },
      false
    )
  }
  const message: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Watch the deploys' }],
    ...(typedBy ? { typedBy } : {})
  }
  const plan = await context.plan(CHAT, message, undefined)
  if (snapshot) {
    expect(plan).toBeNull()
  } else {
    expect(plan?.text).toContain(BOT_FIRST_RUN_RULES)
  }
  context.turnReplied?.(CHAT, 'turn-1', async () => ({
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
  if (snapshot) {
    await vi.waitFor(() => expect(bot.firstRun).toBeUndefined())
    return Boolean(bot.firstRun)
  }
  const next = await context.plan(CHAT, message, undefined)
  return next?.text?.includes(BOT_FIRST_RUN_RULES) ?? false
}

it('ends first run for a snapshot-only owner reply without sending home instructions', async () => {
  expect(await rulesAfterReplyBy(undefined, undefined, true)).toBe(false)
})

it('ends once the owner reply is final, with a worker still holding the turn', async () => {
  expect(await rulesAfterReplyBy(undefined)).toBe(false)
})

it('keeps first run after a teammate opened the turn', async () => {
  expect(await rulesAfterReplyBy(pairedDesktop(TEAMMATE.accountId), [TEAMMATE])).toBe(true)
})

// #64658: a WSL, SSH or `orca serve` host has no account to compare its paired desktop's with, so the
// rules rode every message of the owner's for hours.
it('ends on a host with no account of its own', async () => {
  expect(await rulesAfterReplyBy(pairedDesktop('a1'))).toBe(false)
})
