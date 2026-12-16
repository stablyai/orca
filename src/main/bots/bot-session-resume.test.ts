import { basename, dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionCompactionRow } from '../../shared/agent-session/conversation-context/agent-session-compaction'
import { botContextNoteOf } from '../../shared/bots/bot-context-note'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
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

/** A bot chat whose agent resumes; a turn says whether it carried SOUL.md and what its row names.
 *  A person's turn takes `plan`; mail, like any turn the ride-along doesn't go with, `launchUpdate`. */
function bot(
  soul: string,
  memory: string,
  kind: TurnKind = 'person',
  reads: {
    recentChats?: Parameters<typeof createBotTurnContext>[6]
    unanswered?: Parameters<typeof createBotTurnContext>[7]
    turnEndWaitMs?: number
  } = {}
) {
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
  const context = createBotTurnContext(
    fs,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    reads.recentChats,
    reads.unanswered,
    undefined,
    reads.turnEndWaitMs
  )
  const journal: {
    itemId: string
    revision: number
    sequence: number
    observedAt: number
    body: AgentJournalItemBody
  }[] = []
  /** What each turn end asked the journal for: its scan position. */
  const readSince: (number | null)[] = []
  /** `instructionsKey`: the record's receipt; a resume that has none (a rewind or /clear dropped
   *  it) no longer vouches for the context. */
  const launch = async (
    chain: unknown[],
    instructionsKey: string | null = chain.length > 0 ? 'rules-1' : null
  ) => {
    await botSessionInstructions(
      context,
      [{ id: 'b1', name: 'Scout', agent: 'claude', folderWorkspaceId: 'home' }],
      {
        sessionId: 's1',
        provider: 'claude',
        location: { workspaceId: folderWorkspaceKey('home') },
        providerHandleChain: chain,
        instructionsEachStart: false,
        ...(instructionsKey === null ? {} : { instructionsKey })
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
    readSince,
    started: () => launch([]),
    resumed: () => launch([{ nativeId: 'c1' }]),
    resumedOn: (thread: string) => launch([{ handle: { provider: 'claude', sessionId: thread } }]),
    /** Claude's live handle: the same conversation moves its resume cursor every turn. */
    resumedAt: (nativeId: string, resumeCursor: string) =>
      launch([
        {
          linkId: `l-${resumeCursor}`,
          origin: 'resumed',
          handle: { transport: 'claude-sdk', agent: 'claude', nativeId, resumeCursor }
        }
      ]),
    /** A resume after a rewind, which dropped the record's instructions receipt. */
    resumedAfterRewind: () => launch([{ nativeId: 'c1' }], null),
    /** A turn ended; `compacted` when its history was compacted in it. */
    ended: async (compacted: boolean, gate?: Promise<void>) => {
      const body: AgentJournalItemBody = compacted
        ? agentSessionCompactionRow()
        : { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'ok' }] }
      journal.push({
        itemId: `i${journal.length}`,
        revision: 1,
        sequence: journal.length + 1,
        observedAt: 1,
        body
      })
      context.turnEnded?.('s1', `t${journal.length}`, async (since) => {
        readSince.push(since)
        await gate
        return { items: [...journal], openerIds: new Map() }
      })
      // The next turn waits for the turn end before it reads.
      await new Promise((resolve) => setTimeout(resolve, 0))
    },
    /** `taken: false`: the agent died before it took the turn. `held`: the record's rules receipt,
     *  which a rewind drops. */
    send: async (taken = true, turnKind = kind, held?: string | null) => {
      const plan =
        turnKind === 'person'
          ? await context.plan('s1', HELLO, held)
          : ((await context.launchUpdate?.('s1', MAIL, held)) ?? null)
      if (taken) {
        plan?.given(TAKEN)
      }
      return plan
    },
    turn: async (taken = true, turnKind = kind) => {
      const plan = await chat.send(taken, turnKind)
      return {
        soulSent: plan?.text.includes(files.get(join(FOLDER, 'SOUL.md')) ?? '') ?? false,
        named: plan?.note ? (botContextNoteOf(plan.note)?.changed ?? []) : []
      }
    }
  }
  return chat
}

it.each(['person', 'mail'] as const)(
  'a resumed agent keeps the files its conversation already has on a %s turn, and is sent only a changed one',
  async (kind) => {
    const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind)
    await chat.started()
    expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
    // The same conversation, resumed in this host, still holds the unchanged files.
    await chat.resumed()
    expect(await chat.turn(false)).toEqual({ soulSent: false, named: [] })
    await chat.resumed()
    expect(await chat.turn()).toEqual({ soulSent: false, named: [] })

    // Edited while the agent was stopped; a turn nobody took doesn't use the row up.
    chat.write('SOUL.md', 'Be brief. And kind.')
    await chat.resumed()
    expect(await chat.turn(false)).toEqual({ soulSent: true, named: ['soul'] })
    await chat.resumed()
    expect(await chat.turn()).toEqual({ soulSent: true, named: ['soul'] })
    await chat.resumed()
    expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
    chat.write('MEMORY.md', '- 2026-11-01 ships on Fridays\n- 2026-11-02 likes tea')
    await chat.resumed()
    expect(await chat.turn()).toEqual({ soulSent: false, named: ['memory'] })

    // An Orca restart forgets what the chat had.
    const restarted = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind)
    await restarted.resumed()
    expect(await restarted.turn()).toEqual({ soulSent: true, named: ['soul', 'memory'] })
  }
)

it('a resume whose earlier launch never had a turn taken sends the files once', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays')
  await chat.resumed()
  expect(await chat.turn(false)).toEqual({ soulSent: true, named: ['soul', 'memory'] })
  await chat.resumed()
  expect(await chat.turn()).toEqual({ soulSent: true, named: ['soul', 'memory'] })
  await chat.resumed()
  expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
})

it('a resume of another provider conversation sends the files again', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays')
  await chat.resumedOn('c1')
  await chat.turn()
  await chat.resumedOn('c1')
  expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
  await chat.resumedOn('c2')
  expect(await chat.turn()).toEqual({ soulSent: true, named: [] })
})

it('a compaction makes the next turn send the unchanged files once, then not again', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays')
  await chat.started()
  await chat.turn()
  await chat.ended(false)
  expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
  await chat.ended(true)
  const sent = await chat.send()
  expect(sent?.text).toContain('Be brief.')
  expect(sent?.text).toContain('- 2026-11-01 ships on Fridays')
  expect(sent?.note).toBeUndefined()
  await chat.ended(false)
  expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
  // Kept across a later resume of the same conversation.
  await chat.resumed()
  expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
})

it.each(['person', 'mail'] as const)(
  'a topic edited while the agent was stopped is named on the first %s turn after the resume',
  async (kind) => {
    const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind)
    chat.write('memory/deploys.md', 'Freeze on Fridays.')
    await chat.started()
    await chat.turn()

    await chat.resumed()
    expect((await chat.send())?.text).not.toContain('memory/deploys.md')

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

it('after an Orca restart, whichever turn comes first resends the files, and only once', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays')
  await chat.resumed()
  expect(await chat.turn(true, 'mail')).toEqual({ soulSent: true, named: ['soul', 'memory'] })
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

it('a Claude resume keeps the files while its resume cursor moves within one conversation', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays')
  await chat.resumedAt('c1', 'leaf-1')
  expect(await chat.turn()).toEqual({ soulSent: true, named: ['soul', 'memory'] })
  // A completed turn persists a new cursor for the same conversation.
  await chat.resumedAt('c1', 'leaf-2')
  expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
  await chat.resumedAt('c1', 'leaf-3')
  expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
  // Another conversation id is another conversation.
  await chat.resumedAt('c2', 'leaf-1')
  expect(await chat.turn()).toEqual({ soulSent: true, named: [] })
})

it('a resume after a rewind sends the files again, cursor or not', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays')
  await chat.started()
  await chat.turn()
  await chat.resumed()
  expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
  await chat.resumedAfterRewind()
  const sent = await chat.send()
  expect(sent?.text).toContain('Be brief.')
  expect(sent?.text).toContain('- 2026-11-01 ships on Fridays')
  expect(sent?.note).toBeUndefined()
})

it('a compaction already handled does not drop the files again while a memory step retries', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays')
  await chat.started()
  await chat.turn()
  await chat.ended(false)
  // MEMORY.md goes missing, so the turn end's memory step fails and keeps its scan position.
  chat.remove('MEMORY.md')
  await chat.turn()
  await chat.ended(true)
  const resent = await chat.send()
  expect(resent?.text).toContain('Be brief.')
  // The next turn end reads the same compaction row again (the memory step retries from there).
  await chat.ended(false)
  expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
  await chat.ended(false)
  expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
  const [, ...retries] = chat.readSince
  expect(new Set(retries).size).toBe(1)
  // A later compaction still counts.
  await chat.ended(true)
  expect((await chat.send())?.text).toContain('Be brief.')
})

it.each(['person', 'mail'] as const)(
  'a %s turn planned before a slow turn end applies its compaction does not mark the files known',
  async (kind) => {
    let n = 0
    const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind, {
      // Each turn has another note to carry, so a plan without the files still goes out.
      recentChats: async () => ({ key: `recent-${++n}`, text: `Recent chats ${n}` }),
      unanswered: async () =>
        kind === 'mail' ? { text: `Still open ${++n}`, given: () => {} } : null,
      turnEndWaitMs: 5
    })
    await chat.started()
    await chat.turn()
    await chat.ended(false)
    // The turn end that applies a compaction runs past the next turn's wait.
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    await chat.ended(true, gate)
    const plan = await chat.send(false)
    expect(plan?.text).not.toContain('Be brief.')
    release()
    await new Promise((resolve) => setTimeout(resolve, 0))
    // Taken after the compaction was applied: it carried no files, so they stay unknown.
    plan?.given(TAKEN)
    expect(await chat.turn()).toEqual({ soulSent: true, named: [] })
    expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
  }
)

it('the first turn of a resume that lands before a slow turn end applies its compaction sends the files', async () => {
  let n = 0
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', 'person', {
    recentChats: async () => ({ key: `recent-${++n}`, text: `Recent chats ${n}` }),
    turnEndWaitMs: 5
  })
  await chat.started()
  await chat.turn()
  await chat.ended(false)
  // The idle stop's last turn compacted; its turn end is still running when the chat resumes.
  let release = (): void => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await chat.ended(true, gate)
  await chat.resumed()
  const first = await chat.send()
  expect(first?.text).toContain('Be brief.')
  expect(first?.text).toContain('- 2026-11-01 ships on Fridays')
  release()
  await new Promise((resolve) => setTimeout(resolve, 0))
  // The compaction it then applies makes the next turn send them once more; after that, nothing.
  await chat.resumed()
  expect((await chat.turn()).soulSent).toBe(true)
  await chat.resumed()
  expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
})

it('an unchanged resume with no turn end pending still sends nothing', async () => {
  let n = 0
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', 'person', {
    recentChats: async () => ({ key: `recent-${++n}`, text: `Recent chats ${n}` }),
    turnEndWaitMs: 5
  })
  await chat.started()
  await chat.turn()
  await chat.ended(false)
  await chat.resumed()
  const first = await chat.send()
  expect(first?.text).not.toContain('Be brief.')
  expect(first?.text).toContain('Recent chats')
  await chat.ended(false)
  await chat.resumed()
  expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
})

it('a resume after a turn end whose journal read failed sends the files', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', 'person', { turnEndWaitMs: 5 })
  await chat.started()
  await chat.turn()
  await chat.ended(false)
  // The turn compacted, but its turn end could not read the journal to see it.
  const failed = Promise.reject(new Error('journal unavailable'))
  failed.catch(() => {})
  await chat.ended(true, failed)
  await chat.resumed()
  const first = await chat.send()
  expect(first?.text).toContain('Be brief.')
  expect(first?.text).toContain('- 2026-11-01 ships on Fridays')
  // The next turn end's read still covers the failed one's window (a relaunch reads from the start).
  await chat.ended(false)
  const [failedSince, retrySince] = chat.readSince.slice(-2)
  expect(retrySince === null || (failedSince !== null && retrySince <= failedSince)).toBe(true)
})

it("a resume while a turn end runs past an earlier turn's wait sends the files", async () => {
  let n = 0
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', 'person', {
    recentChats: async () => ({ key: `recent-${++n}`, text: `Recent chats ${n}` }),
    turnEndWaitMs: 5
  })
  await chat.started()
  await chat.turn()
  await chat.ended(false)
  let release = (): void => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await chat.ended(true, gate)
  // A turn gives up waiting for it; the turn end itself keeps running.
  await chat.send(false)
  await chat.resumed()
  const first = await chat.send()
  expect(first?.text).toContain('Be brief.')
  expect(first?.text).toContain('- 2026-11-01 ships on Fridays')
  release()
  await new Promise((resolve) => setTimeout(resolve, 0))
})

it.each(['person', 'mail'] as const)(
  'a %s turn planned before a turn end whose journal read fails does not mark the files known',
  async (kind) => {
    let n = 0
    const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind, {
      recentChats: async () => ({ key: `recent-${++n}`, text: `Recent chats ${n}` }),
      unanswered: async () =>
        kind === 'mail' ? { text: `Still open ${++n}`, given: () => {} } : null,
      turnEndWaitMs: 5
    })
    await chat.started()
    await chat.turn()
    await chat.ended(false)
    // The turn end's journal read runs past the next turn's wait, then fails.
    let fail = (): void => {}
    const gate = new Promise<void>((_, reject) => {
      fail = () => reject(new Error('journal unavailable'))
    })
    gate.catch(() => {})
    await chat.ended(true, gate)
    const plan = await chat.send(false)
    expect(plan?.text).not.toContain('Be brief.')
    fail()
    await new Promise((resolve) => setTimeout(resolve, 0))
    // Taken after the failed read made the copies unknown: it carried no files.
    plan?.given(TAKEN)
    await chat.resumed()
    const first = await chat.send()
    expect(first?.text).toContain('Be brief.')
    expect(first?.text).toContain('- 2026-11-01 ships on Fridays')
  }
)
