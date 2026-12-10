import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { botContextNoteOf } from '../../shared/bots/bot-context-note'
import { botMemorySourcesOf } from '../../shared/bots/bot-memory-source'
import { createBotMemoryRecord } from './bot-memory-record'
import { createBotTurnContext } from './bot-turn-context'
import { HELD_BOT_RULES, TAKEN } from './bot-turn-rules.test-fixture'

const FOLDER = '/home/me/.orca/bots/scout'
const SOUL = join(FOLDER, 'SOUL.md')
const MEMORY = join(FOLDER, 'MEMORY.md')
const TOPIC_DIR = join(FOLDER, 'memory')
const TOPIC_FILE = join(TOPIC_DIR, 'ci.md')

const said = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})

const shellEdit: AgentJournalItemBody = {
  kind: 'tool-call',
  name: 'Bash',
  input: { command: 'echo "- 2026-12-10: note" >> MEMORY.md' },
  state: 'completed'
}

function createHarness(initialMemory: string, initialTopics: Record<string, string> = {}) {
  const files = new Map<string, string>([
    [SOUL, 'Be brief.'],
    [MEMORY, initialMemory]
  ])
  for (const [name, content] of Object.entries(initialTopics)) {
    files.set(join(TOPIC_DIR, name), content)
  }
  const fs = {
    readText: async (path: string) => files.get(path) ?? null,
    replaceText: async (path: string, expected: string, text: string) => {
      if (files.get(path) !== expected) {
        return false
      }
      files.set(path, text)
      return true
    },
    writeText: async (path: string, text: string, options?: { exclusive?: boolean }) => {
      if (options?.exclusive && files.has(path)) {
        return false
      }
      files.set(path, text)
      return true
    },
    listNames: async (dir: string) =>
      dir === TOPIC_DIR
        ? [...files.keys()]
            .filter((p) => p.startsWith(`${TOPIC_DIR}${join('/', 'x').slice(0, 1)}`))
            .map((p) => p.slice(TOPIC_DIR.length + 1))
        : []
  }
  const journals = new Map<string, AgentJournalRenderItem[]>()
  const record = createBotMemoryRecord(fs)
  const context = createBotTurnContext(
    fs,
    undefined,
    {
      sourcesAfter: async (sessionId, after) =>
        botMemorySourcesOf(
          (journals.get(sessionId) ?? [])
            .filter((item) => after === null || item.sequence > after)
            .map(({ body }) => body)
        ),
      turnRanSince: async (sessionId, opened) =>
        (journals.get(sessionId) ?? []).some(
          ({ body }) =>
            body.kind === 'turn' &&
            (body.state === 'running' || opened === null || (body.completedAt ?? opened) >= opened)
        )
    },
    undefined,
    record
  )

  const openChat = (sessionId: string, delivered: boolean) => {
    context.launched(
      sessionId,
      'bot-1',
      FOLDER,
      { soul: 'Be brief.', memory: files.get(MEMORY) ?? null },
      delivered,
      HELD_BOT_RULES
    )
    const journal = journals.get(sessionId) ?? []
    journals.set(sessionId, journal)
    let launchedTurn = false
    let turnIndex = 0
    return {
      startTurn: async () => {
        const msg = said('next')
        const plan = launchedTurn
          ? await context.plan(sessionId, msg)
          : await context.launchUpdate!(sessionId, msg)
        launchedTurn = true
        plan?.given(TAKEN)
        return plan
      },
      endTurn: async (body: AgentJournalItemBody) => {
        turnIndex += 1
        const turnId = `t-${sessionId}-${turnIndex}`
        const seq = journal.length + 1
        journal.push(
          { itemId: `u-${seq}`, revision: 1, sequence: seq, observedAt: seq, body: said('go') },
          { itemId: `b-${seq}`, revision: 1, sequence: seq + 1, observedAt: seq + 1, body },
          {
            itemId: `r-${seq}`,
            revision: 1,
            sequence: seq + 2,
            observedAt: seq + 2,
            body: { kind: 'turn', turnId, state: 'completed', userItemId: `u-${seq}` }
          }
        )
        context.turnEnded!(sessionId, turnId, async (since) => ({
          items: since === null ? journal : journal.filter((item) => item.sequence > since),
          openers: new Map([[`u-${seq}`, journal[journal.length - 3]!]])
        }))
        await record.after('bot-1', async () => undefined)
      }
    }
  }

  return { files, openChat }
}

describe('bot memory self-edit baseline (#63318)', () => {
  it('credits a resumed chat turn own MEMORY.md (with turn-end normalization) and memory/ topic edits to that chat', async () => {
    const { files, openChat } = createHarness('# Memory\n- 2026-11-01 owner fact\n', {
      'ci.md': '# CI\n'
    })
    openChat('home-resumed', true)
    const chat = openChat('home-resumed', false)
    await chat.startTurn()

    files.set(MEMORY, '# Memory\n- 2026-11-01 owner fact\n- 2026-12-10: bot self fact\n')
    files.set(TOPIC_FILE, '# CI\n- new topic note\n')
    await chat.endTurn(shellEdit)

    expect(files.get(MEMORY)).toContain('- 2026-12-10 bot self fact')
    const nextPlan = await chat.startTurn()
    expect(nextPlan?.text ?? '').not.toContain('MEMORY.md changed outside this chat')
    expect(nextPlan?.text ?? '').not.toContain('memory/ topic files changed outside this chat')
    expect(nextPlan?.note).toBeUndefined()
  })

  it('still omits outside-edit memory notices on a fresh-process resume without prior state', async () => {
    const { files, openChat } = createHarness('# Memory\n- 2026-11-01 owner fact\n', {
      'ci.md': '# CI\n'
    })
    const chat = openChat('home-fresh-resumed', false)
    await chat.startTurn()

    files.set(MEMORY, '# Memory\n- 2026-11-01 owner fact\n- 2026-12-10: fresh resume fact\n')
    files.set(TOPIC_FILE, '# CI\n- fresh resume topic\n')
    await chat.endTurn(shellEdit)

    const nextPlan = await chat.startTurn()
    expect(nextPlan?.text ?? '').not.toContain('MEMORY.md changed outside this chat')
    expect(nextPlan?.text ?? '').not.toContain('memory/ topic files changed outside this chat')
    expect(nextPlan?.note ? (botContextNoteOf(nextPlan.note)?.changed ?? []) : []).not.toContain('memory')
  })

  it('still reports external MEMORY.md or topic edits made after turn N ends', async () => {
    const { files, openChat } = createHarness('# Memory\n- 2026-11-01 owner fact\n', {
      'ci.md': '# CI\n'
    })
    openChat('home-resumed', true)
    const chat = openChat('home-resumed', false)
    await chat.startTurn()
    files.set(MEMORY, '# Memory\n- 2026-11-01 owner fact\n- 2026-12-10: bot self fact\n')
    await chat.endTurn(shellEdit)

    files.set(MEMORY, `${files.get(MEMORY)}- 2026-12-11 external owner edit\n`)
    files.set(TOPIC_FILE, '# CI\n- external topic edit\n')
    const nextPlan = await chat.startTurn()
    expect(nextPlan?.text).toContain('MEMORY.md changed outside this chat')
    expect(nextPlan?.text).toContain('memory/ topic files changed outside this chat')
    expect(botContextNoteOf(nextPlan!.note!)?.changed).toEqual(['memory'])
  })

  it('still notifies Chat B when Chat A edits MEMORY.md and memory/ topics', async () => {
    const { files, openChat } = createHarness('# Memory\n- 2026-11-01 owner fact\n', {
      'ci.md': '# CI\n'
    })
    const chatA = openChat('chat-a', true)
    const chatB = openChat('chat-b', true)
    await chatB.startTurn()
    await chatA.startTurn()

    files.set(MEMORY, '# Memory\n- 2026-11-01 owner fact\n- 2026-12-10: from chat A\n')
    files.set(TOPIC_FILE, '# CI\n- from chat A\n')
    await chatA.endTurn(shellEdit)

    expect(await chatA.startTurn()).toBeNull()
    const planB = await chatB.startTurn()
    expect(planB?.text).toContain('MEMORY.md changed outside this chat')
    expect(planB?.text).toContain('memory/ topic files changed outside this chat')
  })
})
