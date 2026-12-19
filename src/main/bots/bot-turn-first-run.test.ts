// First-run rules ask a bot to write SOUL.md only while it is confirmed missing or Orca's seed (#52596);
// any other SOUL.md, or one that could not be read, gets the append-only rule.
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { BOT_CREATED_KICKOFF } from '../../shared/bot-created-kickoff'
import { starterSoul } from '../../shared/bot-soul'
import { proposalSoul, templateProposal } from '../../shared/bots/bot-proposal'
import { BOT_TEMPLATES } from '../../shared/bots/bot-templates'
import { createBotMemoryRecord } from './bot-memory-record'
import { createBotTurnContext } from './bot-turn-context'
import { HELD_BOT_RULES, TAKEN } from './bot-turn-rules.test-fixture'

const FOLDER = '/home/me/.orca/bots/scout'
const SOUL = join(FOLDER, 'SOUL.md')
const MEMORY = join(FOLDER, 'MEMORY.md')
const WRITE_SOUL = 'Then write SOUL.md'
const APPEND_SOUL = "SOUL.md is your owner's: keep everything already in it as it is"
const KICKOFF: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  origin: 'bot-created',
  blocks: [{ type: 'text', text: BOT_CREATED_KICKOFF }]
}
const OWNER: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'Is the build green?' }]
}
const MAIL: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  from: { kind: 'agent', senders: [], orchestration: null },
  blocks: [{ type: 'text', text: '[Worker report] The build is green.' }]
}

/** A first-run Home chat. SOUL.md is the given text; null: missing. An `unreadable` SOUL.md exists
 *  but its read fails. */
function firstRunChat(soul: string | null, { unreadable = false } = {}) {
  const files = new Map([[MEMORY, '']])
  if (soul !== null) {
    files.set(SOUL, soul)
  }
  const fs = {
    readText: async (path: string) =>
      unreadable && path === SOUL ? null : (files.get(path) ?? null),
    fileMissing: async (path: string) => !files.has(path),
    replaceText: async () => true,
    writeText: async () => true
  }
  const context = createBotTurnContext(
    fs,
    { active: () => true, turnReplied: () => null },
    undefined,
    undefined,
    createBotMemoryRecord(fs)
  )
  context.launched('s1', 'bot-1', FOLDER, { soul, memory: '' }, true, HELD_BOT_RULES, false)
  return {
    write: (path: string, text: string) => files.set(path, text),
    /** The text a turn is sent, by a person's message (`plan`) or an uncarried one (`launchUpdate`). */
    turn: async (message: AgentJournalMessageItem | null): Promise<string> => {
      const plan = message
        ? await context.plan('s1', message)
        : await context.launchUpdate?.('s1', MAIL)
      plan?.given(TAKEN)
      return plan?.text ?? ''
    },
    launchUpdate: async (message: AgentJournalMessageItem): Promise<string> => {
      const plan = await context.launchUpdate?.('s1', message)
      plan?.given(TAKEN)
      return plan?.text ?? ''
    }
  }
}

/** The rules a first-run Chat turn is sent, by a person's words or by an uncarried turn. */
async function firstRunTurn(
  soul: string | null,
  carried: boolean,
  options?: { unreadable?: boolean }
): Promise<string> {
  return firstRunChat(soul, options).turn(carried ? OWNER : null)
}

const OWNERS_SOULS = [
  [
    'edited',
    '# Scout\n\nI triage the queue.\n\n## Nightly\n\n1. Read new issues.\n2. Label them.\n'
  ],
  ['the starter with notes added', `${starterSoul('Scout')}\n## Nightly\n\n1. Read new issues.\n`],
  ['written right under its heading', '# Scout\r\nI triage the queue.\r\n'],
  [
    'from a template with a section added',
    `${proposalSoul('Scout', templateProposal(BOT_TEMPLATES[0]))}\n## Nightly\n\n1. Read new issues.\n`
  ]
]

describe('first run and SOUL.md', () => {
  it.each(OWNERS_SOULS)(
    'only lets the bot append "## How I work" to a SOUL.md that is %s',
    async (_label, soul) => {
      const text = await firstRunTurn(soul, true)
      expect(text).toContain('## First run')
      expect(text).toContain(APPEND_SOUL)
      expect(text).not.toContain(WRITE_SOUL)
    }
  )

  it('asks to write a SOUL.md that is confirmed missing', async () => {
    const text = await firstRunTurn(null, true)
    expect(text).toContain(WRITE_SOUL)
    expect(text).not.toContain(APPEND_SOUL)
  })

  it.each(['plan', 'launchUpdate'] as const)(
    'rechecks native memory after the first-run SOUL.md probe (%s)',
    async (kind) => {
      let on = true
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      let entered!: () => void
      const probing = new Promise<void>((resolve) => (entered = resolve))
      const files = new Map([[MEMORY, '- Remembered\n']])
      const fs = {
        readText: async (path: string) => files.get(path) ?? null,
        fileMissing: async (path: string) => {
          entered()
          await gate
          on = false
          return !files.has(path)
        },
        replaceText: async () => true,
        writeText: async () => true
      }
      const context = createBotTurnContext(
        fs,
        { active: () => true, turnReplied: () => null },
        undefined,
        undefined,
        createBotMemoryRecord(fs),
        undefined,
        undefined,
        undefined,
        () => ({ name: 'Scout', nativeMemory: { on } })
      )
      context.launched(
        's1',
        'bot-1',
        FOLDER,
        { soul: null, memory: '' },
        true,
        { ...HELD_BOT_RULES, agent: 'codex' },
        false
      )
      const pending =
        kind === 'plan' ? context.plan('s1', OWNER) : context.launchUpdate?.('s1', OWNER)
      await probing
      release()
      const plan = await pending
      plan?.given(TAKEN)
      const text = plan?.text ?? ''
      expect(text).toContain(WRITE_SOUL)
      expect(text).not.toContain('Remembered')
      expect(text).not.toContain('Memory & home')
      expect(text).toContain('Native bot memory is off')
    }
  )

  it('only lets the bot append to a SOUL.md that exists but could not be read', async () => {
    const text = await firstRunTurn('# Scout\n\nI triage the queue.\n', true, { unreadable: true })
    expect(text).toContain(APPEND_SOUL)
    expect(text).not.toContain(WRITE_SOUL)
  })

  it('does not prepend first-run rules on mail, automation, connector, or restart-continuation turns', async () => {
    expect(await firstRunTurn(starterSoul('Scout'), false)).toBe('')
    const chat = firstRunChat(starterSoul('Scout'))
    expect(await chat.turn({ ...OWNER, memorySource: 'automation:nightly' })).not.toContain(
      '## First run'
    )
    expect(await chat.turn({ ...OWNER, origin: 'connector' })).not.toContain('## First run')
    expect(await chat.launchUpdate({ ...OWNER, origin: 'automation-run' })).not.toContain(
      '## First run'
    )
    expect(await chat.launchUpdate({ ...OWNER, origin: 'restart-continuation' })).not.toContain(
      '## First run'
    )
  })

  it('picks the rule from SOUL.md as each turn starts', async () => {
    const chat = firstRunChat(starterSoul('Scout'))
    expect(await chat.launchUpdate(KICKOFF)).toContain(WRITE_SOUL)
    chat.write(SOUL, '# Scout\n\nI watch the build.\n')
    expect(await chat.turn(OWNER)).toContain(APPEND_SOUL)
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
  })
})
