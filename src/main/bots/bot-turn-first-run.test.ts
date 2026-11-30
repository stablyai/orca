// First-run rules ask a bot to write SOUL.md only while it is missing, Orca's seed or its own (#52596).
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { BOT_CREATED_KICKOFF } from '../../shared/bot-created-kickoff'
import { starterSoul } from '../../shared/bot-soul'
import { proposalSoul, templateProposal } from '../../shared/bots/bot-proposal'
import { BOT_TEMPLATES } from '../../shared/bots/bot-templates'
import { createBotMemoryRecord } from './bot-memory-record'
import { createBotTurnContext } from './bot-turn-context'
import { HELD_BOT_RULES, TAKEN } from './bot-turn-rules.test-fixture'

const FOLDER = '/home/me/.orca/bots/scout'
const SOUL = join(FOLDER, 'SOUL.md')
const WRITE_SOUL = 'Then write SOUL.md'
const APPEND_SOUL = "SOUL.md is your owner's: change nothing in it"
const KICKOFF: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: BOT_CREATED_KICKOFF }]
}
const OWNER: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'Is the build green?' }]
}

/** A first-run Home chat. SOUL.md is the given text; null: missing, or unreadable when said so. */
function firstRunChat(soul: string | null, unreadable = false) {
  const files = new Map([[join(FOLDER, 'MEMORY.md'), '']])
  if (soul !== null) {
    files.set(SOUL, soul)
  }
  const reads: string[] = []
  const fs = {
    readText: async (path: string) => {
      reads.push(path)
      return files.get(path) ?? null
    },
    missing: async (path: string) => !unreadable && !files.has(path),
    replaceText: async () => true,
    writeText: async () => true
  }
  let active = true
  const record = createBotMemoryRecord(fs)
  const context = createBotTurnContext(
    fs,
    { active: () => active, ownerTurnEnded: () => {} },
    undefined,
    undefined,
    record
  )
  context.launched('s1', 'bot-1', FOLDER, { soul, memory: '' }, true, HELD_BOT_RULES)
  const journal: AgentJournalRenderItem[] = []
  const row = (body: AgentJournalItemBody): string => {
    const itemId = `i${journal.length}`
    journal.push({ itemId, revision: 1, sequence: journal.length + 1, observedAt: 1, body })
    return itemId
  }
  return {
    reads,
    write: (text: string) => files.set(SOUL, text),
    endFirstRun: () => (active = false),
    /** The text a turn is sent, by a message or by an uncarried turn. */
    turn: async (message: AgentJournalMessageItem | null): Promise<string> => {
      const plan = message ? await context.plan('s1', message) : await context.launchUpdate?.('s1')
      plan?.given(TAKEN)
      return plan?.text ?? ''
    },
    /** A turn that `message` opened ends, having written SOUL.md as `wrote` in its own rows. */
    endedWriting: async (message: AgentJournalMessageItem, wrote: string) => {
      const userItemId = row(message)
      files.set(SOUL, wrote)
      row({
        kind: 'diff',
        path: SOUL,
        patch: { head: '', byteLength: 0, digest: '', truncated: false }
      })
      const turnId = `t${journal.length}`
      row({ kind: 'turn', turnId, state: 'completed', userItemId })
      context.turnEnded?.('s1', turnId, async () => ({ items: journal, openerIds: new Map() }))
      await record.after('bot-1', async () => undefined)
    }
  }
}

/** The rules a first-run Chat turn is sent, by a person's words or by an uncarried turn. */
async function firstRunTurn(
  soul: string | null,
  carried: boolean,
  unreadable = false
): Promise<string> {
  return firstRunChat(soul, unreadable).turn(carried ? OWNER : null)
}

const OWNERS_SOULS = [
  [
    'edited',
    '# Scout\n\nI triage the queue.\n\n## Nightly\n\n1. Read new issues.\n2. Label them.\n'
  ],
  ['the starter with notes added', `${starterSoul('Scout')}\n## Nightly\n\n1. Read new issues.\n`],
  [
    'from a template with a section added',
    `${proposalSoul('Scout', templateProposal(BOT_TEMPLATES[0]))}\n## Nightly\n\n1. Read new issues.\n`
  ]
]

describe('first run and SOUL.md', () => {
  it.each(OWNERS_SOULS)(
    'only lets the bot append "## How I work" to a SOUL.md that is %s',
    async (_label, soul) => {
      for (const carried of [true, false]) {
        const text = await firstRunTurn(soul, carried)
        expect(text).toContain('## First run')
        expect(text).toContain(APPEND_SOUL)
        expect(text).not.toContain(WRITE_SOUL)
      }
    }
  )

  it('asks to write a missing SOUL.md, and never touches one it cannot read', async () => {
    for (const carried of [true, false]) {
      expect(await firstRunTurn(null, carried)).toContain(WRITE_SOUL)
      const unreadable = await firstRunTurn(null, carried, true)
      expect(unreadable).toContain('## First run')
      expect(unreadable).not.toContain(WRITE_SOUL)
      expect(unreadable).not.toContain(APPEND_SOUL)
    }
  })

  it("keeps asking to write the SOUL.md the bot's kickoff wrote, until someone else changes it", async () => {
    const chat = firstRunChat(starterSoul('Scout'))
    expect(await chat.turn(KICKOFF)).toContain(WRITE_SOUL)
    await chat.endedWriting(
      KICKOFF,
      '# Scout\n\nI watch the build.\n\n## How I work\n\n- Watches: CI\n'
    )
    expect(await chat.turn(OWNER)).toContain(WRITE_SOUL)
    expect(await chat.turn(null)).toContain(WRITE_SOUL)

    chat.write('# Scout\n\nI watch the build, quietly.\n')
    expect(await chat.turn(OWNER)).toContain(APPEND_SOUL)
  })

  it('reads SOUL.md for an uncarried turn only during first run', async () => {
    const chat = firstRunChat('# Scout\n\nI triage the queue.\n')
    await chat.turn(null)
    expect(chat.reads).toContain(SOUL)
    chat.reads.length = 0
    chat.endFirstRun()
    await chat.turn(null)
    expect(chat.reads).not.toContain(SOUL)
  })

  it.each([
    ['the starter', starterSoul('Scout')],
    ['the starter saved with CRLF', starterSoul('Scout').replace(/\n/g, '\r\n')],
    ['the starter of a bot since renamed', starterSoul('Old name')],
    [
      'the starter with only its heading renamed',
      starterSoul('Old name').replace('Old name', 'Scout')
    ],
    ['only its heading', '# Scout\n'],
    ['seeded from a purpose', proposalSoul('Scout', { purpose: 'Watch app startup time' })],
    [
      'seeded from a purpose naming a channel',
      proposalSoul('Scout', { purpose: '#eng-alerts triage' })
    ],
    [
      'seeded from an offer card',
      proposalSoul('Scout', {
        purpose: 'Triage relay issues',
        watches: 'GitHub issues labelled relay',
        reports: 'Here, weekday mornings',
        automations: ['Weekdays 9:00: triage new relay issues', 'Fridays: summary']
      }).replace(/\n/g, '\r\n')
    ],
    ...BOT_TEMPLATES.map((template): [string, string] => [
      `seeded from the ${template.id} template`,
      proposalSoul(template.name, templateProposal(template))
    ])
  ])('still asks to write SOUL.md while it is %s', async (_label, soul) => {
    expect(await firstRunTurn(soul, true)).toContain(WRITE_SOUL)
    expect(await firstRunTurn(soul, false)).toContain(WRITE_SOUL)
  })
})
