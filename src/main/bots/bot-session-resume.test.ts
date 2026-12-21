import { basename, dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionBotContextKeys } from '../../shared/agent-session/lifecycle/agent-session-record'
import { botContextNoteOf } from '../../shared/bots/bot-context-note'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botSessionInstructions } from './bot-session-instructions'
import { createBotTurnContext } from './bot-turn-context'
import type { BotTurnLists } from './bot-turn-lists'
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
    provider?: 'antigravity' | 'claude'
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
        provider: reads.provider ?? 'claude',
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
    opened: (origin: 'created' | 'resumed', root = 'c1') =>
      context.openedInstructions?.('s1', { origin, context: root }),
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

it.each(['person', 'mail'] as const)(
  'recovers from the opening prompt on each compaction, advancing only on a taken %s turn',
  async (kind) => {
    const chat = bot('Be brief.', '- stable', kind, { provider: 'antigravity' })
    await chat.started()
    chat.opened('created')
    chat.compacted()
    expect((await chat.send())?.text).not.toContain('MEMORY.md')
    chat.compacted()
    chat.compacted()
    expect((await chat.send())?.text).not.toContain('MEMORY.md')
    chat.write('MEMORY.md', '- stable\n- added')
    expect((await chat.send())?.text).toContain('changed outside this chat')
    chat.compacted()
    await chat.resumed()
    chat.opened('resumed')
    const retry = await chat.send(false)
    expect(retry?.text).toContain('+2 - added')
    expect(retry?.text).not.toContain('- stable')
    expect(retry?.text).not.toContain('changed outside this chat')
    expect(retry?.note).toBeUndefined()
    expect((await chat.send())?.text).toBe(retry?.text)
    expect(await chat.send()).toBeNull()
    chat.compacted()
    chat.compacted()
    expect((await chat.send())?.text).toBe(retry?.text)
    chat.compacted()
    chat.write('MEMORY.md', '- stable')
    expect((await chat.send())?.text).not.toContain('MEMORY.md')
    expect(await chat.send()).toBeNull()
    chat.compacted()
    chat.write('MEMORY.md', '- stable\n- new external edit')
    const edited = await chat.send()
    expect(edited?.text).toContain('+2 - new external edit')
    expect(edited?.note && botContextNoteOf(edited.note)?.changed).toEqual(['memory'])
  }
)

it('keeps the confirmed opening through a failed resume only for the same context', async () => {
  const chat = bot('Be brief.', '- original', 'person', { provider: 'antigravity' })
  await chat.started()
  chat.opened('created')
  chat.write('MEMORY.md', '- original\n- added')
  await chat.resumed() // The provider failed before confirming the open.
  await chat.resumed()
  chat.opened('resumed')
  chat.compacted()
  const recovered = await chat.send()
  expect(recovered?.text).toContain('+2 - added')
  expect(recovered?.text).not.toContain('- original')

  await chat.resumed()
  await chat.resumed()
  chat.opened('resumed', 'c2')
  chat.compacted()
  expect((await chat.send())?.text).toContain('- original\n- added')
})

it('binds a replacement to its own launch and never borrows it for another session root', async () => {
  const chat = bot('Be brief.', '- original', 'person', { provider: 'antigravity' })
  await chat.started()
  chat.opened('created')
  chat.write('MEMORY.md', '- replacement')
  await chat.resumed()
  chat.opened('created', 'c2')
  chat.compacted()
  expect((await chat.send())?.text).not.toContain('MEMORY.md')
  await chat.resumed()
  chat.opened('resumed', 'c3')
  chat.compacted()
  const next = await chat.send()
  expect(next?.text).toContain('- replacement')
  expect(next?.text).not.toContain('changed outside this chat')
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

it('sends each changed list independently and retries an unconfirmed clear', async () => {
  const lists: BotTurnLists = {
    chats: { key: 'a', text: 'Tango' },
    work: { key: '1', text: 'Build' }
  }
  const chat = bot('Scout', '', 'person', { recentChats: async () => lists })
  await chat.started()
  expect((await chat.send())?.text).toBe('Tango\n\nBuild')
  lists.chats = { key: 'b', text: 'Echo' }
  expect((await chat.send())?.text).toBe('Echo')
  lists.work = { key: '2', text: 'Deploy' }
  expect((await chat.send())?.text).toBe('Deploy')
  lists.chats = null
  await chat.send(false)
  expect((await chat.send())?.text).toContain('no other chats')
  expect(await chat.send()).toBeNull()
})

it('keeps owner chats private and scopes even identical work to the current audience', async () => {
  let account = 'kim'
  const { recentChats } = createBotTurnNotes({
    audience: () => ({ kind: 'teammates', people: [{ accountId: account, name: account }] }),
    agent: () => 'claude',
    recentChats: async () => ({ key: 'a', text: 'Owner chat' }),
    activeWork: async () => ({ key: '1', text: 'Build' }),
    bot: () => null,
    routeIdleItems: () => undefined
  })
  const chat = bot('Scout', '', 'person', { recentChats })
  await chat.started()
  expect((await chat.send())?.text).toBe('Build')
  expect(await chat.send()).toBeNull()
  account = 'lee'
  expect((await chat.send())?.text).toBe('Build')
})

it('recovers empty lists independently when compaction overtakes a send', async () => {
  const lists: BotTurnLists = { chats: null, work: null }
  const chat = bot('Scout', '', 'person', { recentChats: async () => lists })
  await chat.started()
  expect((await chat.send())?.text ?? '').toBe('')
  lists.chats = { key: 'a', text: 'Tango' }
  const pending = await chat.send(false)
  expect(pending?.text).toBe('Tango')
  chat.compacted()
  lists.chats = undefined
  const partial = await chat.send()
  expect(partial?.text).toContain('no live work')
  expect(partial?.text).not.toContain('no other chats')
  lists.chats = null
  const recovered = await chat.send()
  expect(recovered?.text).toContain('no other chats')
  expect(recovered?.text).not.toContain('no live work')
  pending?.given(TAKEN)
  expect(await chat.send()).toBeNull()
})

it('reasserts a clear after rewinding into a mail turn', async () => {
  const chat = bot('Scout', '', 'person', { recentChats: async () => ({ work: null }) })
  await chat.started()
  await chat.send()
  await chat.send(true, 'mail', null)
  expect((await chat.send())?.text ?? '').toContain('no live work')
  expect(await chat.send()).toBeNull()
})
