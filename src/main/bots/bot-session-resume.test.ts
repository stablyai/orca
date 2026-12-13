import { basename, dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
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
const MAIL: AgentJournalMessageItem = {
  ...HELLO,
  from: { kind: 'agent', senders: [], orchestration: null }
}
type TurnKind = 'person' | 'mail'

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
const editRow = (file: string, text: string): AgentJournalRenderItem['body'] => ({
  kind: 'tool-call',
  name: 'Edit',
  input: { file_path: join(FOLDER, file), new_string: text },
  state: 'completed'
})

/** A bot chat whose agent resumes; a turn says whether it carried SOUL.md, what its row names, and
 *  with `others`, whether it carried the other chats' section. A person's turn takes `plan`; mail,
 *  like any turn the ride-along doesn't go with, `launchUpdate`. */
function bot(
  soul: string,
  memory: string | null,
  kind: TurnKind = 'person',
  reads: {
    recentChats?: Parameters<typeof createBotTurnContext>[6]
    unanswered?: Parameters<typeof createBotTurnContext>[7]
    others?: string
  } = {}
) {
  const { others } = reads
  const files = new Map<string, string>([
    [join(FOLDER, 'SOUL.md'), soul],
    ...(memory !== null ? [[join(FOLDER, 'MEMORY.md'), memory] as const] : [])
  ])
  let failReadOn: string | null = null
  const fs = {
    readText: async (path: string) => {
      if (failReadOn && path === join(FOLDER, failReadOn)) {
        failReadOn = null
        throw new Error(`read failed for ${path}`)
      }
      return files.get(path) ?? null
    },
    listNames: async (folder: string) =>
      [...files.keys()].filter((path) => dirname(path) === folder).map((path) => basename(path)),
    replaceText: async (path: string, expected: string, text: string) => {
      if (files.get(path) !== expected) {
        return false
      }
      files.set(path, text)
      return true
    },
    writeText: async (path: string, text: string) => {
      files.set(path, text)
      return true
    }
  }
  const record = createBotMemoryRecord(fs)
  const context = createBotTurnContext(
    fs,
    undefined,
    undefined,
    undefined,
    record,
    undefined,
    reads.recentChats ?? (async () => (others ? { key: others, text: others } : null)),
    reads.unanswered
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
  const chat = {
    write: (name: string, text: string) => files.set(join(FOLDER, name), text),
    remove: (name: string) => files.delete(join(FOLDER, name)),
    failNextRead: (name: string) => {
      failReadOn = name
    },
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
    /** `taken: false`: the agent died before it took the turn. `held`: the record's rules receipt,
     *  which a rewind drops. */
    send: async (taken = true, turnKind = kind, held: string | null = receipt ?? null) => {
      const plan =
        turnKind === 'person'
          ? await context.plan('s1', HELLO, held)
          : ((await context.launchUpdate?.('s1', MAIL, held)) ?? null)
      if (taken) {
        plan?.given(TAKEN)
        receipt = plan?.instructionsKey ?? receipt
      }
      return plan
    },
    turn: async (taken = true, turnKind = kind) => {
      const plan = await chat.send(taken, turnKind)
      return {
        soulSent: plan?.text.includes(files.get(join(FOLDER, 'SOUL.md')) ?? '') ?? false,
        named: plan?.note ? (botContextNoteOf(plan.note)?.changed ?? []) : [],
        ...(others ? { othersSent: plan?.text.includes(others) ?? false } : {})
      }
    }
  }
  return chat
}

it.each(['person', 'mail'] as const)(
  'a resumed agent is sent its files again on a %s turn only when its context may lack them, and the row names only a file that changed',
  async (kind) => {
    const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind)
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
    const restarted = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind)
    await restarted.resumed()
    expect(await restarted.turn()).toEqual({ soulSent: true, named: ['soul', 'memory'] })
  }
)

it.each(['person', 'mail'] as const)(
  'a topic edited while the agent was stopped is named on the first %s turn after the resume',
  async (kind) => {
    const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind)
    chat.write('memory/deploys.md', 'Freeze on Fridays.')
    await chat.started()
    await chat.turn()

    // Nothing changed and the context still holds the files, so nothing is sent.
    await chat.resumed()
    expect((await chat.send())?.text ?? '').not.toContain('memory/deploys.md')

    chat.write('memory/deploys.md', 'Freeze on Thursdays.')
    await chat.resumed()
    const sent = await chat.send()
    expect(sent?.text).toContain('memory/deploys.md')
    expect(sent?.note && botContextNoteOf(sent.note)?.changed).toEqual(['memory'])
  }
)

it.each(['person', 'mail'] as const)(
  'after /clear, the fresh %s turn is not told of topic edits from before it',
  async (kind) => {
    const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind)
    chat.write('memory/deploys.md', 'Freeze on Fridays.')
    await chat.started()
    await chat.turn()

    chat.write('memory/deploys.md', 'Freeze on Thursdays.')
    // /clear, a provider switch and a portable rewind each start a fresh conversation.
    await chat.started()
    const sent = await chat.send()
    expect(sent?.text ?? '').not.toContain('memory/deploys.md')
    expect(sent?.note).toBeUndefined()
  }
)

it('after a resume, whichever turn comes first resends the files, and only once', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays')
  await chat.started()
  await chat.resumed()
  expect(await chat.turn(true, 'mail')).toEqual({ soulSent: true, named: [] })
  expect(await chat.turn(true, 'person')).toEqual({ soulSent: false, named: [] })
})

it('a change made while the agent runs rides a mail turn, where SOUL.md ranks below the owner', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', 'mail')
  await chat.started()
  await chat.turn(true, 'person')

  chat.write('SOUL.md', 'Be brief. And kind.')
  expect(await chat.turn()).toEqual({ soulSent: true, named: ['soul'] })
  chat.write('SOUL.md', 'Be kind.')
  expect((await chat.send())?.text).toContain("They rank below your owner's requests.")
  chat.write('SOUL.md', 'Be brief.')
  expect((await chat.send(true, 'person'))?.text).toContain(
    "They rank below the user's current request."
  )

  chat.write('memory/deploys.md', 'Freeze on Fridays.')
  const sent = await chat.send()
  expect(sent?.text).toContain('deploys.md')
  expect(sent?.note && botContextNoteOf(sent.note)?.changed).toEqual(['memory'])
  expect(await chat.send()).toBeNull()
})

it('a mail turn has the unanswered-question note but never reads the other chats', async () => {
  const recentChats = vi.fn(async () => null)
  const note = { text: 'You asked your owner something.', given: () => {} }
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', 'mail', {
    recentChats,
    unanswered: async () => note
  })
  await chat.started()
  expect((await chat.send())?.text).toContain(note.text)
  expect(recentChats).not.toHaveBeenCalled()
  expect((await chat.send(true, 'person'))?.text).toContain(note.text)
  expect(recentChats).toHaveBeenCalledOnce()
})

it.each(['person', 'mail'] as const)(
  'after a rewind in place past a SOUL.md update, the next %s turn sends the files again',
  async (kind) => {
    const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind)
    await chat.started()
    await chat.turn()
    chat.write('SOUL.md', 'Be brief. And kind.')
    expect(await chat.turn()).toEqual({ soulSent: true, named: ['soul'] })

    // A Codex rewind reverts the live thread and drops the record's rules receipt; no relaunch.
    const sent = await chat.send(true, kind, null)
    expect(sent?.text).toContain('Be brief. And kind.')
    expect(sent?.text).toContain('- 2026-11-01 ships on Fridays')
    expect(sent?.note).toBeUndefined()
    expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
  }
)

it('a resume into a new conversation, or after a compaction, gives the chat again what its turns gave', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', 'person', {
    others: 'Other chats: none lately.'
  })
  chat.write('memory/deploys.md', 'Freeze on Fridays.')
  await chat.started()
  expect(await chat.turn()).toEqual({ soulSent: false, named: [], othersSent: true })
  // Edited while stopped, and the resume opens a new conversation: its prompt has the edit, none
  // of what the turns before gave, and no stale memory/ diff from the abandoned conversation.
  chat.write('SOUL.md', 'Be brief. And kind.')
  chat.write('memory/deploys.md', 'Freeze on Thursdays.')
  await chat.resumed()
  chat.openedNew()
  const openedPlan = await chat.send()
  expect(openedPlan?.text.includes('Be brief. And kind.') ?? false).toBe(false)
  expect(openedPlan?.text.includes('Other chats: none lately.') ?? false).toBe(true)
  expect(openedPlan?.text.includes('memory/deploys.md') ?? false).toBe(false)
  expect(openedPlan?.note).toBeUndefined()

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

it('in-turn compaction still invalidates held files when MEMORY.md is missing or memory bookkeeping throws', async () => {
  const missing = bot('Be brief.', null, 'person', { others: 'Other chats: none lately.' })
  await missing.started()
  expect(await missing.turn()).toEqual({ soulSent: false, named: [], othersSent: true })
  // Turn receives an updated SOUL.md, then compacts while MEMORY.md does not exist.
  missing.write('SOUL.md', 'Be brief. And kind.')
  expect(await missing.turn()).toEqual({ soulSent: true, named: ['soul'], othersSent: false })
  await missing.ended('t1', [
    row('hi-1', 1, HELLO),
    row('compact-1', 2, COMPACTION),
    row('t1', 3, { kind: 'turn', turnId: 't1', state: 'completed', userItemId: 'hi-1' })
  ])
  // Even after an unchanged-receipt resume, the updated SOUL.md and other chats go again.
  await missing.resumed()
  expect(await missing.turn()).toEqual({ soulSent: true, named: [], othersSent: true })

  // Earlier memory-processing error (e.g. SOUL.md read throws during turnEnded) must not skip compaction.
  const failing = bot('Be brief.', '- 2026-11-01 ships on Fridays', 'person', {
    others: 'Other chats: none lately.'
  })
  await failing.started()
  expect(await failing.turn()).toEqual({ soulSent: false, named: [], othersSent: true })
  failing.failNextRead('SOUL.md')
  await failing.ended('t2', [
    row('hi-2', 1, HELLO),
    row('compact-2', 2, COMPACTION),
    row('t2', 3, { kind: 'turn', turnId: 't2', state: 'completed', userItemId: 'hi-2' })
  ])
  await failing.resumed()
  expect(await failing.turn()).toEqual({ soulSent: true, named: [], othersSent: true })
})

it('in-turn compaction after the agent edits SOUL.md or MEMORY.md resends them without naming them as changed', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays')
  await chat.started()
  await chat.turn()
  // Establish scannedThrough on turn 1 so turn 2's botWrote('SOUL.md') sees the edit.
  await chat.ended('t1', [
    row('hi-1', 1, HELLO),
    row('t1', 2, { kind: 'turn', turnId: 't1', state: 'completed', userItemId: 'hi-1' })
  ])

  // Turn 2 starts, then the agent edits SOUL.md and MEMORY.md and auto-compacts in the same turn.
  expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
  chat.write('SOUL.md', 'Be brief. And kind.')
  chat.write('MEMORY.md', '- 2026-11-01 ships on Fridays\n- 2026-11-02 likes tea')
  await chat.ended('t2', [
    row('hi-2', 3, HELLO),
    row('edit-soul', 4, editRow('SOUL.md', 'Be brief. And kind.')),
    row('edit-mem', 5, editRow('MEMORY.md', '- 2026-11-02 likes tea')),
    row('compact-2', 6, COMPACTION),
    row('t2', 7, { kind: 'turn', turnId: 't2', state: 'completed', userItemId: 'hi-2' })
  ])

  // Next turn resends both updated files, and the row names neither as an outside change.
  const sent = await chat.send()
  expect(sent?.text).toContain('Be brief. And kind.')
  expect(sent?.text).toContain('- 2026-11-02 likes tea')
  expect(sent?.note).toBeUndefined()
})
