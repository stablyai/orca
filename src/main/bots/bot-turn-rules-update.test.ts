import { describe, expect, it } from 'vitest'
import { botRulesBlock } from './bot-preamble'
import { botLaunchedTurnRules, botRulesKey, withBotRulesUpdate } from './bot-turn-rules-update'
import { TAKEN } from './bot-turn-rules.test-fixture'

// Old layout: Tools before SOUL.md, and Rules after MEMORY.md with the old worker-follow-up rule.
const OLD_LAYOUT_RULES_BLOCK = [
  '## Tools',
  '',
  '- List projects with `orca repo list`.',
  '',
  '## Rules',
  '',
  '- When Orca notes a worker for this conversation, send follow-ups on that work to it.'
].join('\n')

describe('bot turn rules update across preamble layouts', () => {
  it('replaces both old Tools and Rules sections for a chat resumed from the old layout', () => {
    const oldReceipt = botRulesKey({ block: OLD_LAYOUT_RULES_BLOCK, name: 'Scout' })
    const newBlock = botRulesBlock('claude')
    let rules = botLaunchedTurnRules({
      block: newBlock,
      name: 'Scout',
      delivered: false,
      recorded: oldReceipt,
      rebuilt: false
    })

    const update = withBotRulesUpdate(rules, oldReceipt, null, (next) => {
      rules = next
    })

    expect(update).not.toBeNull()
    expect(update?.instructionsKey).toBe(botRulesKey({ block: newBlock, name: 'Scout' }))
    expect(update?.instructionsKey).not.toBe(oldReceipt)
    // Header explicitly supersedes old-layout Tools + Rules sections (where Rules sat after MEMORY.md),
    // not just text before SOUL.md, while keeping SOUL.md, MEMORY.md and the request intact.
    const header = update?.text.split('\n\n')[0] ?? ''
    expect(header).toContain('Tools and Rules')
    expect(header).toContain('everything before SOUL.md')
    expect(header).toContain('SOUL.md, MEMORY.md')
    expect(update?.text).toContain(newBlock)

    // Recording the receipt stops the update from resending on the next turn.
    update?.given(TAKEN)
    const nextTurn = withBotRulesUpdate(rules, rules.recorded, null, (next) => {
      rules = next
    })
    expect(nextTurn).toBeNull()
  })
})
