import { basename, dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { BotHomeDigests } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  decodePersistedAgentSessionRecord,
  encodeAgentSessionRecord
} from '../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  agentSessionInstructionsContext,
  recordAgentSessionInstructionsKey
} from '../runtime/agent-session/records/agent-session-instructions-receipt'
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
  const launch = async (chain: unknown[], botHomeDigests?: BotHomeDigests) => {
    await botSessionInstructions(
      context,
      [{ id: 'b1', name: 'Scout', agent: 'claude', folderWorkspaceId: 'home' }],
      {
        sessionId: 's1',
        provider: 'claude',
        location: { workspaceId: folderWorkspaceKey('home') },
        providerHandleChain: chain,
        botHomeDigests,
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
    started: () => launch([]),
    resumed: (botHomeDigests?: BotHomeDigests) => launch([{ nativeId: 'c1' }], botHomeDigests),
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
  'a resumed agent is sent its files again on a %s turn, and the row names only a file that changed',
  async (kind) => {
    const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind)
    await chat.started()
    expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
    await chat.resumed()
    // Never taken, so the next resume sends the files again.
    expect(await chat.turn(false)).toEqual({ soulSent: true, named: [] })
    await chat.resumed()
    expect(await chat.turn()).toEqual({ soulSent: true, named: [] })

    // Edited while the agent was stopped; a turn nobody took doesn't use the row up.
    chat.write('SOUL.md', 'Be brief. And kind.')
    await chat.resumed()
    expect(await chat.turn(false)).toEqual({ soulSent: true, named: ['soul'] })
    await chat.resumed()
    expect(await chat.turn()).toEqual({ soulSent: true, named: ['soul'] })
    chat.write('MEMORY.md', '- 2026-11-01 ships on Fridays\n- 2026-11-02 likes tea')
    await chat.resumed()
    expect(await chat.turn()).toEqual({ soulSent: true, named: ['memory'] })

    // Older sessions with no receipt resend the files without claiming either changed.
    const restarted = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind)
    await restarted.resumed()
    expect(await restarted.turn()).toEqual({ soulSent: true, named: [] })
  }
)

it('after a restart, only a file changed since the last taken turn is named', async () => {
  const chat = bot('Be brief.', 'one')
  await chat.started()
  chat.write('SOUL.md', 'Be kind.')
  const plan = await chat.send()
  const record = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 's1' }))
  const taken = recordAgentSessionInstructionsKey(record, {
    sessionId: record.sessionId,
    fence: record.lease.runtimeFence,
    context: agentSessionInstructionsContext(record),
    botHomeDigests: plan?.botHomeDigests
  })
  const saved = decodePersistedAgentSessionRecord(encodeAgentSessionRecord(taken)).record
  const restarted = bot('Be kind.', 'two')
  await restarted.resumed(saved.botHomeDigests)
  expect(await restarted.turn()).toEqual({ soulSent: true, named: ['memory'] })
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
