import { describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from './bot.test-fixture'
import { botRulesBlock } from './bot-preamble'
import { botSessionInstructions } from './bot-session-instructions'
import { createBotTurnContext } from './bot-turn-context'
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
  it('replaces both old Tools and Rules sections for a chat resumed from the old layout', async () => {
    const oldReceipt = botRulesKey({ block: OLD_LAYOUT_RULES_BLOCK, name: 'Scout' })
    const newBlock = botRulesBlock('claude')
    let rules = botLaunchedTurnRules({
      block: newBlock,
      name: 'Scout',
      delivered: false,
      recorded: oldReceipt,
      rebuilt: false
    })

    const update = await withBotRulesUpdate(rules, oldReceipt, null, (next) => {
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
    const nextTurn = await withBotRulesUpdate(rules, rules.recorded, null, (next) => {
      rules = next
    })
    expect(nextTurn).toBeNull()
  })

  it('delivers the 4 wake-only lines on the next turn after an unconnected bot connects Slack', async () => {
    const memFs = {
      readText: async () => null,
      replaceText: async () => true,
      writeText: async () => true
    }
    const currentBot = makeTestBot({
      id: 'b1',
      name: 'Scout',
      agent: 'claude',
      folderWorkspaceId: 'home-b1'
    })
    const turnContext = createBotTurnContext(
      memFs,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => currentBot
    )
    const sessionId = 'sess-connect-slack'
    const preamble = await botSessionInstructions(
      turnContext,
      [currentBot],
      {
        sessionId,
        provider: 'claude',
        location: { workspaceId: folderWorkspaceKey('home-b1') },
        providerHandleChain: [],
        instructionsEachStart: false
      },
      '/tmp/bot-home',
      null,
      memFs
    )
    const hiddenNeedles = [
      "Where you were woken (the GitHub issue or pull request, Linear issue or Slack thread Orca's note names)",
      'Slack is always you, the bot: `orca slack`',
      'Where woken: `orca bot reply --text',
      'Leave a Slack thread (`orca bot reply --leave-thread`)'
    ]
    for (const needle of hiddenNeedles) {
      expect(preamble).not.toContain(needle)
    }

    const launchedKey = turnContext.launchedInstructions?.(sessionId)?.key
    expect(launchedKey).toBeTruthy()
    const msg = {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'hello' }]
    }
    expect(await turnContext.plan(sessionId, msg, launchedKey)).toBeNull()

    const slack = { teamId: 'T1', appId: 'A1' }
    currentBot.slack = slack
    currentBot.slackApps = [slack]

    const update = await turnContext.plan(sessionId, msg, launchedKey)
    expect(update).not.toBeNull()
    expect(update?.text).toContain('[Orca rules update:')
    for (const needle of hiddenNeedles) {
      expect(update?.text).toContain(needle)
    }
    expect(update?.instructionsKey).toBe(
      botRulesKey({ block: botRulesBlock('claude', currentBot), name: currentBot.name })
    )

    update?.given(TAKEN)
    expect(await turnContext.plan(sessionId, msg, update?.instructionsKey)).toBeNull()
  })
})
