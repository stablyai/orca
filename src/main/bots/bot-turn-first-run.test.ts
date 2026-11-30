// First-run rules ask a bot to write SOUL.md only while it is still the file Orca seeded (#52596).
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { starterSoul } from '../../shared/bot-soul'
import { proposalSoul, templateProposal } from '../../shared/bots/bot-proposal'
import { BOT_TEMPLATES } from '../../shared/bots/bot-templates'
import { botFirstRunRules } from './bot-preamble'
import { createBotTurnContext } from './bot-turn-context'
import { HELD_BOT_RULES, TAKEN } from './bot-turn-rules.test-fixture'

const FOLDER = '/home/me/.orca/bots/scout'
const WRITE_SOUL = 'Then write SOUL.md'

/** The rules a first-run Chat turn is sent, by a person's words or by an uncarried turn. */
async function firstRunTurn(soul: string | null, carried: boolean): Promise<string> {
  const files = new Map([[join(FOLDER, 'MEMORY.md'), '']])
  if (soul !== null) {
    files.set(join(FOLDER, 'SOUL.md'), soul)
  }
  const fs = {
    readText: async (path: string) => files.get(path) ?? null,
    replaceText: async () => true,
    writeText: async () => true
  }
  const context = createBotTurnContext(fs, {
    rules: (_botId, _sessionId, current) => botFirstRunRules(current),
    ownerTurnEnded: () => {}
  })
  context.launched('s1', 'bot-1', FOLDER, { soul, memory: '' }, true, HELD_BOT_RULES)
  const plan = carried
    ? await context.plan('s1', {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Is the build green?' }]
      })
    : await context.launchUpdate?.('s1')
  plan?.given(TAKEN)
  return plan?.text ?? ''
}

describe('first run and SOUL.md', () => {
  it.each([
    [
      'edited',
      '# Scout\n\nI triage the queue.\n\n## Nightly\n\n1. Read new issues.\n2. Label them.\n'
    ],
    [
      'the starter with notes added',
      `${starterSoul('Scout')}\n## Nightly\n\n1. Read new issues.\n`
    ],
    [
      'from a template with a section added',
      `${proposalSoul('Scout', templateProposal(BOT_TEMPLATES[0]))}\n## Nightly\n\n1. Read new issues.\n`
    ],
    // Unreadable reads as null too, and it may still hold the owner's file.
    ['missing or unreadable', null]
  ])('never asks to rewrite a SOUL.md that is %s', async (_label, soul) => {
    for (const carried of [true, false]) {
      const text = await firstRunTurn(soul, carried)
      expect(text).toContain('## First run')
      expect(text).not.toContain(WRITE_SOUL)
    }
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
