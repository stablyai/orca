import { basename, dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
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

/** A bot chat whose agent resumes; a turn says whether it carried SOUL.md and what its row names. */
function bot(soul: string, memory: string) {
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
  const context = createBotTurnContext(fs)
  const launch = async (chain: unknown[]) => {
    await botSessionInstructions(
      context,
      [{ id: 'b1', name: 'Scout', agent: 'claude', folderWorkspaceId: 'home' }],
      {
        sessionId: 's1',
        provider: 'claude',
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
    /** `taken: false`: the agent died before it took the turn. */
    turn: async (taken = true) => {
      const plan = await context.plan('s1', HELLO)
      if (taken) {
        plan?.given(TAKEN)
      }
      return {
        soulSent: plan?.text.includes(files.get(join(FOLDER, 'SOUL.md')) ?? '') ?? false,
        named: plan?.note ? (botContextNoteOf(plan.note)?.changed ?? []) : []
      }
    }
  }
}

it('a resumed agent is sent its files again, and the row names only a file that changed', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays')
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

  // An Orca restart forgets what the chat had, so it names nothing it cannot compare (#57051).
  const restarted = bot('Be brief.', '- 2026-11-01 ships on Fridays')
  await restarted.resumed()
  expect(await restarted.turn()).toEqual({ soulSent: true, named: [] })
})
