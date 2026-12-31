import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { basename, dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionBotContextKeys } from '#shared/agent-session/lifecycle/agent-session-record'
import { botContextNoteOf } from '#shared/bots/turns/bot-context-note'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { botSessionInstructions } from '../chats/bot-session-instructions'
import { createBotTurnContext } from './bot-turn-context'
import { createBotTurnNotes } from './bot-turn-notes'
import { botRulesBlock } from './bot-preamble'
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
      [
        {
          id: 'b1',
          name: 'Scout',
          agent: 'claude',
          folderWorkspaceId: 'home',
          choices: BOT_WORK_CHOICE_DEFAULTS
        }
      ],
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

it('after compaction, whichever turn comes first resends the files, and only once', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays')
  await chat.started()
  chat.compacted()
  await chat.resumed()
  expect(await chat.turn(true, 'mail')).toEqual({ soulSent: true, named: [] })
  expect(await chat.turn(true, 'person')).toEqual({ soulSent: false, named: [] })
})

it('keeps owner chats private and scopes even identical work to the current audience', async () => {
  let account = 'kim'
  const { recentChats } = createBotTurnNotes({
    audience: () => ({ kind: 'teammates', people: [{ accountId: account, name: account }] }),
    agent: () => 'claude',
    recentChats: async () => ({ key: 'a', text: 'Owner chat' }),
    activeWork: async () => ({ key: '1', text: 'Build' }),
    choices: () => BOT_WORK_CHOICE_DEFAULTS,
    bot: () => null,
    routeIdleItems: () => undefined,
    itemUidsInMail: async () => []
  })
  const chat = bot('Scout', '', 'person', { recentChats })
  await chat.started()
  expect((await chat.send())?.text).toBe('Build')
  expect(await chat.send()).toBeNull()
  account = 'lee'
  expect((await chat.send())?.text).toBe('Build')
})

// Told that its opening instructions are current when they are not, a bot goes on under replaced rules.
it('tells a compacted Codex bot its opening rules are current only when they are', async () => {
  const owner = { name: 'Scout', choices: BOT_WORK_CHOICE_DEFAULTS }
  const files = { soul: 'Be brief.', memory: '- 2026-11-01 ships on Fridays' }
  const readText = async (path: string) => (path.endsWith('SOUL.md') ? files.soul : files.memory)
  const none = undefined
  const context = createBotTurnContext(
    { readText, replaceText: async () => false, writeText: async () => false },
    ...([none, none, none, none, none, none, none] as const),
    () => owner
  )
  let held: string | null = null
  const launch = (created: boolean) =>
    context.launched(
      's1',
      'b1',
      FOLDER,
      files,
      created,
      {
        block: botRulesBlock('codex', owner, []),
        agent: 'codex',
        name: owner.name,
        delivered: created,
        recorded: held,
        rebuilt: false
      },
      !created
    )
  const opened = (created: boolean) =>
    context.openedInstructions?.('s1', { context: 'C1', source: 'opening-or-launch', created })
  const rules = async (at = 'C1') => {
    const plan = await context.plan('s1', HELLO, held, 'm1', at)
    plan?.given(TAKEN)
    held = plan?.instructionsKey ?? held
    return plan?.standing?.rules
  }
  const compacted = () => {
    held = null
    context.compacted?.('s1', undefined, 'C1')
    return rules()
  }
  const whole = expect.stringContaining('Your name is Juno.')
  const current = expect.stringMatching(/^\[Orca: Your name .* are current\./)

  launch(true)
  opened(true)
  await rules()
  owner.name = 'Juno'
  expect(await rules()).toEqual(whole)
  expect(await compacted()).toEqual(whole)
  expect(await compacted()).toEqual(whole)
  owner.name = 'Scout'
  expect(await compacted()).toEqual(current)

  owner.name = 'Juno'
  launch(false)
  opened(false)
  expect(await rules()).toEqual(whole)
  expect(await compacted()).toEqual(current)
  held = null
  expect(await rules('C2')).toEqual(whole)

  launch(false)
  context.openedInstructions?.('s1', null)
  expect(await compacted()).toEqual(whole)

  // The new process brings the new rules only with the next compaction, and the last turn was refused.
  launch(false)
  opened(false)
  held = null
  context.compacted?.('s1', undefined, 'C1')
  await context.plan('s1', HELLO, held, 'm2', 'C1')
  owner.name = 'Nova'
  launch(false)
  opened(false)
  expect(await rules()).toEqual(expect.stringContaining('Your name is Nova.'))
  expect(await compacted()).toEqual(current)
})
