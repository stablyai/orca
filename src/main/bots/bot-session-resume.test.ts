import { basename, dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionBotContextKeys } from '../../shared/agent-session/lifecycle/agent-session-record'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import { botContextNoteOf } from '../../shared/bots/bot-context-note'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botSessionInstructions } from './bot-session-instructions'
import { createBotTurnContext } from './bot-turn-context'
import { botActiveWorkSection } from './bot-active-work'
import { botRecentChatsSection } from './bot-recent-chats'
import { createBotTurnNotes } from './bot-turn-notes'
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
    recordedKeys?: AgentSessionBotContextKeys
    recordedRules?: string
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
    reads.unanswered
  )
  let instructionsKey = reads.recordedRules
  let botContextKeys = reads.recordedKeys
  const launch = async (chain: unknown[]) => {
    await botSessionInstructions(
      context,
      [{ id: 'b1', name: 'Scout', agent: 'claude', folderWorkspaceId: 'home' }],
      {
        sessionId: 's1',
        provider: 'claude',
        instructionsKey,
        botContextKeys,
        location: { workspaceId: folderWorkspaceKey('home') },
        providerHandleChain: chain,
        instructionsEachStart: false
      },
      FOLDER,
      null,
      fs
    )
    if (chain.length === 0) {
      const launched = context.launchedInstructions?.('s1')
      instructionsKey = launched?.key
      botContextKeys = launched?.botContextKeys
    }
    // The launch's read of memory/ lands after it.
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  const chat = {
    write: (name: string, text: string) => files.set(join(FOLDER, name), text),
    recorded: () => ({ instructionsKey, botContextKeys }),
    started: () => launch([]),
    resumed: () => launch([{ nativeId: 'c1' }]),
    compacted: () => {
      context.compacted?.('s1')
      botContextKeys = undefined
    },
    /** `taken: false`: the agent died before it took the turn. `held`: the record's rules receipt,
     *  which a rewind drops. */
    send: async (taken = true, turnKind = kind, held?: string | null) => {
      const plan =
        turnKind === 'person'
          ? await context.plan('s1', HELLO, held)
          : ((await context.launchUpdate?.('s1', MAIL, held)) ?? null)
      if (taken && plan) {
        if (plan.instructionsKey !== undefined) {
          instructionsKey = plan.instructionsKey
        }
        if (plan.botContextKeys) {
          botContextKeys = { ...botContextKeys, ...plan.botContextKeys }
        }
        plan.given(TAKEN)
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
  'a resumed agent skips unchanged files on a %s turn, sends edits once, and re-sends after compaction',
  async (kind) => {
    const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind)
    await chat.started()
    expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
    // Unchanged across idle eviction sends nothing extra.
    await chat.resumed()
    expect(await chat.turn()).toEqual({ soulSent: false, named: [] })

    // Edited while the agent was stopped; a turn nobody took doesn't use the update up.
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

    // Compaction clears what the agent holds so the next turn re-sends current SOUL.md once.
    chat.compacted()
    expect(await chat.turn()).toEqual({ soulSent: true, named: [] })
    expect(await chat.turn()).toEqual({ soulSent: false, named: [] })

    // An Orca restart with persisted keys skips unchanged files.
    const { instructionsKey, botContextKeys } = chat.recorded()
    const restarted = bot(
      'Be brief. And kind.',
      '- 2026-11-01 ships on Fridays\n- 2026-11-02 likes tea',
      kind,
      { recordedRules: instructionsKey, recordedKeys: botContextKeys }
    )
    await restarted.resumed()
    expect(await restarted.turn()).toEqual({ soulSent: false, named: [] })

    // Legacy record saved before this change (no stored keys) sends once and never crashes.
    const legacy = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind)
    await legacy.resumed()
    expect(await legacy.turn()).toEqual({ soulSent: true, named: ['soul', 'memory'] })
    expect(await legacy.turn()).toEqual({ soulSent: false, named: [] })
  }
)

it.each(['person', 'mail'] as const)(
  'a topic edited while the agent was stopped is named on the first %s turn after the resume',
  async (kind) => {
    const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind)
    chat.write('memory/deploys.md', 'Freeze on Fridays.')
    await chat.started()
    await chat.turn()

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

it('after compaction, whichever turn comes first resends the files, and only once', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays')
  await chat.started()
  chat.compacted()
  await chat.resumed()
  expect(await chat.turn(true, 'mail')).toEqual({ soulSent: true, named: [] })
  expect(await chat.turn(true, 'person')).toEqual({ soulSent: false, named: [] })
})

it('preserves the recent-chats digest across resume and clears it on compaction or /clear', async () => {
  const digest = { text: '[Orca: your other chats active in the last 48 h]\nchat-2', key: 'k1' }
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', 'person', {
    recentChats: async () => ({ chats: digest })
  })
  await chat.started()
  expect((await chat.send())?.text).toContain(digest.text)
  await chat.resumed()
  expect(await chat.send()).toBeNull()
  chat.compacted()
  expect((await chat.send())?.text).toContain(digest.text)
  await chat.started()
  expect((await chat.send())?.text).toContain(digest.text)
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

function listChat() {
  const state = { chats: ['tango'], work: [7], offline: false, account: '', name: 'Scout' }
  const { recentChats } = createBotTurnNotes({
    audience: () =>
      state.account
        ? { kind: 'teammates', people: [{ accountId: state.account, name: state.account }] }
        : { kind: 'owner' },
    agent: () => 'codex',
    recentChats: async () => {
      if (state.offline) {
        throw new Error('unavailable')
      }
      return botRecentChatsSection(
        state.name,
        state.chats.map((id) => ({
          id,
          title: id,
          lastActivityAt: 0,
          lastSaid: null,
          workers: [],
          self: false
        })),
        0
      )
    },
    activeWork: async () =>
      botActiveWorkSection(
        state.work.map((n) => makeTestBotItem(n)),
        [],
        { now: 0 }
      ),
    bot: () => null,
    routeIdleItems: () => undefined
  })
  const open = (recorded?: {
    instructionsKey?: string
    botContextKeys?: AgentSessionBotContextKeys
  }) =>
    bot('Scout', '', 'person', {
      recentChats,
      recordedKeys: recorded?.botContextKeys,
      recordedRules: recorded?.instructionsKey
    })
  return { state, open }
}

it('sends only changed lists, and retries each unconfirmed clear independently', async () => {
  const { state, open } = listChat()
  const chat = open()
  await chat.started()
  const first = await chat.send()
  expect(first?.text).toContain('tango')
  expect(first?.text).toContain('Item 7')
  expect(await chat.send()).toBeNull()
  state.chats.push('foxtrot')
  const chats = await chat.send()
  expect(chats?.text).toContain('foxtrot')
  expect(chats?.text).toContain('tango')
  expect(chats?.text).not.toContain('Item 7')
  state.work = [8]
  const work = await chat.send()
  expect(work?.text).toContain('Item 8')
  expect(work?.text).not.toContain('tango')
  state.work = [9]
  state.chats = ['echo']
  const both = await chat.send()
  expect(both?.text).toContain('echo')
  expect(both?.text).toContain('Item 9')
  state.offline = true
  state.work = []
  await chat.send(false)
  await chat.resumed()
  const cleared = await chat.send()
  expect(cleared?.text).toContain('no live work')
  expect(cleared?.text).not.toContain('no other chats')
  state.offline = false
  expect(await chat.send()).toBeNull()
  state.chats = []
  await chat.send(false)
  expect((await chat.send())?.text).toContain('no other chats')
  expect(await chat.send()).toBeNull()
})

it('recovers a legacy digest one list at a time across restarts', async () => {
  const { state, open } = listChat()
  state.offline = true
  state.chats = []
  const chat = open({ botContextKeys: { recentChats: 'a'.repeat(64) } })
  await chat.resumed()
  expect((await chat.send())?.text).toContain('Item 7')
  state.offline = false
  const cold = open(chat.recorded())
  await cold.resumed()
  const next = await cold.send()
  expect(next?.text).toContain('no other chats')
  expect(next?.text).not.toContain('Item 7')
  expect(await cold.send()).toBeNull()
})

it.each(['person', 'mail'] as const)(
  'reasserts empty lists after a rewind starting with %s',
  async (kind) => {
    const { state, open } = listChat()
    const chat = open()
    await chat.started()
    await chat.send()
    state.chats = []
    state.work = []
    await chat.send()
    expect(await chat.send()).toBeNull()
    state.offline = true
    const first = await chat.send(true, kind, null)
    const person = kind === 'mail' ? await chat.send() : first
    expect(person?.text).toContain('no live work')
    state.offline = false
    const next = await chat.send()
    expect(next?.text).toContain('no other chats')
    expect(next?.text).not.toContain('no live work')
    expect(await chat.send()).toBeNull()
  }
)

it('reasserts empty lists after compaction overtakes a send, once each becomes readable', async () => {
  const { state, open } = listChat()
  state.chats = []
  state.work = []
  const chat = open()
  await chat.started()
  expect((await chat.send())?.text ?? '').toBe('')
  state.chats = ['tango']
  state.work = [7]
  const pending = await chat.send(false)
  expect(pending?.text).toContain('tango')
  expect(pending?.text).toContain('Item 7')

  chat.compacted()
  state.chats = []
  state.work = []
  state.offline = true
  const first = await chat.send()
  expect(first?.text).toContain('no live work')
  expect(first?.text).not.toContain('no other chats')
  state.offline = false
  const next = await chat.send()
  expect(next?.text).toContain('no other chats')
  expect(next?.text).not.toContain('no live work')

  pending?.given(TAKEN)
  expect(pending?.uncertain?.()).toBeUndefined()
  expect(await chat.send()).toBeNull()
})

it('distinguishes lost receipts from a fresh or confirmed empty thread', async () => {
  const { state, open } = listChat()
  state.chats = []
  state.work = []
  const chat = open()
  await chat.resumed()
  const repair = await chat.send()
  expect(repair?.text).toContain('no other chats')
  expect(repair?.text).toContain('no live work')
  const cold = open(chat.recorded())
  await cold.resumed()
  expect(await cold.send()).toBeNull()
  await cold.started()
  expect(await cold.send()).toBeNull()
})

it('never reuses a different audience’s work receipt or resends owner chats to teammates', async () => {
  const { state, open } = listChat()
  const chat = open()
  await chat.started()
  await chat.send()
  state.account = 'a'
  state.work = [8]
  const scoped = await chat.send()
  expect(scoped?.text).toContain('Item 8')
  expect(scoped?.text).not.toContain('Item 7')
  expect(scoped?.text).not.toContain('tango')
  state.account = 'b'
  expect((await chat.send())?.text).toContain('Item 8')
})

it('refreshes the chat command address without repeating unchanged work', async () => {
  const { state, open } = listChat()
  const chat = open()
  await chat.started()
  await chat.send()
  state.name = 'Robin'
  const renamed = await chat.send()
  expect(renamed?.text).toContain('--to bot:Robin')
  expect(renamed?.text).not.toContain('Item 7')
  expect(await chat.send()).toBeNull()
})
