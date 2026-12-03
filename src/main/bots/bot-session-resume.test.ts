import { basename, dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { botContextNoteOf } from '../../shared/bots/bot-context-note'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { createBotMemoryRecord } from './bot-memory-record'
import { botSessionInstructions } from './bot-session-instructions'
import { createBotTurnContext } from './bot-turn-context'
import { TAKEN } from './bot-turn-rules.test-fixture'

const FOLDER = '/home/me/.orca/bots/scout'
const HELLO: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'hi' }]
}

const row = (itemId: string, sequence: number, body: AgentJournalRenderItem['body']) => ({
  itemId,
  revision: 1,
  sequence,
  observedAt: sequence,
  body
})
const COMPACTION: AgentJournalRenderItem['body'] = {
  kind: 'status',
  text: 'Context compacted',
  presentation: 'compaction'
}
const COMPACT: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: '/compact' }],
  command: { name: 'compact' }
}

/** A bot chat whose agent resumes; a turn says whether it carried SOUL.md, what its row names, and
 *  with `others`, whether it carried the other chats' section. */
function bot(soul: string, memory: string, others?: string) {
  const files = new Map([
    [join(FOLDER, 'SOUL.md'), soul],
    [join(FOLDER, 'MEMORY.md'), memory]
  ])
  const fs = {
    readText: async (path: string) => files.get(path) ?? null,
    listNames: async (folder: string) =>
      [...files.keys()].filter((path) => dirname(path) === folder).map((path) => basename(path)),
    replaceText: async () => false,
    writeText: async () => false
  }
  const record = createBotMemoryRecord(fs)
  const context = createBotTurnContext(
    fs,
    undefined,
    undefined,
    undefined,
    record,
    undefined,
    async () => (others ? { key: others, text: others } : null)
  )
  /** The session record's rules receipt, written once a turn that owes it is taken. */
  let receipt: string | undefined
  const launch = async (chain: unknown[]) => {
    await botSessionInstructions(
      context,
      [{ id: 'b1', name: 'Scout', agent: 'claude', folderWorkspaceId: 'home' }],
      {
        sessionId: 's1',
        provider: 'claude',
        instructionsKey: receipt,
        location: { workspaceId: folderWorkspaceKey('home') },
        providerHandleChain: chain,
        instructionsEachStart: false
      },
      FOLDER,
      null,
      fs
    )
    // The launch's read of memory/ lands after it.
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return {
    write: (name: string, text: string) => files.set(join(FOLDER, name), text),
    started: () => launch([]),
    resumed: () => launch([{ nativeId: 'c1' }]),
    /** The resumed agent couldn't reopen its conversation and opened a new one. */
    openedNew: () => {
      receipt = context.launchedInstructions?.('s1', true)?.key ?? receipt
    },
    /** The owner's /compact ran. */
    compactCommand: () => context.handedOver?.('s1', COMPACT),
    /** A turn ended whose window read `items`. */
    ended: async (turnId: string, items: AgentJournalRenderItem[]) => {
      context.turnEnded?.('s1', turnId, async () => ({ items, openerIds: new Map() }))
      await record.after('b1', async () => undefined)
    },
    /** A /clear, a rewind or an agent switch drops the record's receipt. */
    dropReceipt: () => {
      receipt = undefined
    },
    /** `taken: false`: the agent died before it took the turn. */
    turn: async (taken = true) => {
      const plan = await context.plan('s1', HELLO, receipt ?? null)
      if (taken) {
        plan?.given(TAKEN)
        receipt = plan?.instructionsKey ?? receipt
      }
      return {
        soulSent: plan?.text.includes(files.get(join(FOLDER, 'SOUL.md')) ?? '') ?? false,
        named: plan?.note ? (botContextNoteOf(plan.note)?.changed ?? []) : [],
        ...(others ? { othersSent: plan?.text.includes(others) ?? false } : {})
      }
    }
  }
}

it('a resumed agent is sent its files again only when its context may lack them, and the row names only a file that changed', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays')
  await chat.started()
  expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
  // Resumed into the context its turns were taken in, which still holds the files.
  await chat.resumed()
  expect(await chat.turn()).toEqual({ soulSent: false, named: [] })

  // Edited while the agent was stopped; a turn nobody took doesn't use the row up.
  chat.write('SOUL.md', 'Be brief. And kind.')
  await chat.resumed()
  expect(await chat.turn(false)).toEqual({ soulSent: true, named: ['soul'] })
  await chat.resumed()
  expect(await chat.turn()).toEqual({ soulSent: true, named: ['soul'] })
  chat.write('MEMORY.md', '- 2026-11-01 ships on Fridays\n- 2026-11-02 likes tea')
  await chat.resumed()
  expect(await chat.turn()).toEqual({ soulSent: false, named: ['memory'] })

  // Without the receipt Orca can't tell what the context holds, so the files go again.
  chat.dropReceipt()
  await chat.resumed()
  expect(await chat.turn()).toEqual({ soulSent: true, named: [] })

  // An Orca restart forgets what the chat had.
  const restarted = bot('Be brief.', '- 2026-11-01 ships on Fridays')
  await restarted.resumed()
  expect(await restarted.turn()).toEqual({ soulSent: true, named: ['soul', 'memory'] })
})

it('a resume into a new conversation, or after a compaction, gives the chat again what its turns gave', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', 'Other chats: none lately.')
  await chat.started()
  expect(await chat.turn()).toEqual({ soulSent: false, named: [], othersSent: true })
  // Edited while stopped, and the resume opens a new conversation: its prompt has the edit, but
  // none of what the turns before gave.
  chat.write('SOUL.md', 'Be brief. And kind.')
  await chat.resumed()
  chat.openedNew()
  expect(await chat.turn()).toEqual({ soulSent: false, named: [], othersSent: true })

  // A compaction may drop what the turns gave; nothing changed, so the row names nothing. After a
  // /compact the next turn gives it again, once: that turn's end also reads the /compact's own row.
  chat.compactCommand()
  expect(await chat.turn()).toEqual({ soulSent: true, named: [], othersSent: true })
  await chat.ended('answered', [
    row('compact', 1, COMPACT),
    row('compacted', 2, COMPACTION),
    row('hi', 3, HELLO),
    row('answered', 4, { kind: 'turn', turnId: 'answered', state: 'completed', userItemId: 'hi' })
  ])
  expect(await chat.turn()).toEqual({ soulSent: false, named: [], othersSent: false })
  // After the agent's own, in a turn, the next resume gives it again too.
  await chat.ended('compacting', [
    row('hi-again', 5, HELLO),
    row('compacted-again', 6, COMPACTION),
    row('compacting', 7, {
      kind: 'turn',
      turnId: 'compacting',
      state: 'completed',
      userItemId: 'hi-again'
    })
  ])
  await chat.resumed()
  expect(await chat.turn()).toEqual({ soulSent: true, named: [], othersSent: true })
})
