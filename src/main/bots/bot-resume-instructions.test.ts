import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { botContextNoteOf } from '../../shared/bots/bot-context-note'
import { botSessionInstructions } from './bot-session-instructions'
import { createBotTurnContext } from './bot-turn-context'
import { makeTestBot } from './bot.test-fixture'
import { HELD_BOT_RULES } from './bot-turn-rules.test-fixture'

const FOLDER = join('bot-homes', 'release-manager')
const OWNER: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'Check the release.' }]
}
const AUTOMATION: AgentJournalMessageItem = {
  ...OWNER,
  automationRun: {
    runId: 'run-1',
    automation: {
      id: 'auto-1',
      name: 'Release check',
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      dtstart: 0,
      rrule: 'FREQ=DAILY',
      workspaceId: 'release'
    },
    trigger: 'scheduled',
    instructionsLength: 5
  }
}

function home(provider: 'codex' | 'claude') {
  const bot = makeTestBot({ name: 'Release Manager', agent: provider })
  const files = new Map([
    [join(FOLDER, 'SOUL.md'), 'Write release notes from merged pull requests.'],
    [join(FOLDER, 'MEMORY.md'), '- Release notes belong in the release body.']
  ])
  const fs = {
    readText: async (path: string) => files.get(path) ?? null,
    writeText: async () => false,
    replaceText: async () => false
  }
  const context = createBotTurnContext(fs)
  return { bot, fs, context, files }
}

async function resumeWithoutReceipt(provider: 'codex' | 'claude') {
  const { bot, fs, context } = home(provider)
  const instructions = await botSessionInstructions(
    context,
    [bot],
    {
      sessionId: 'release-chat',
      provider,
      location: { workspaceId: `folder:${bot.folderWorkspaceId}` },
      providerHandleChain: [{ id: 'thread-without-bot-instructions' }],
      instructionsEachStart: false
    },
    FOLDER,
    null,
    fs
  )
  return { context, instructions }
}

describe('bot instructions for a provider thread opened without them', () => {
  it.each(['owner', 'automation'] as const)(
    'restores identity, tools and rules before the first Codex %s turn',
    async (source) => {
      const { context } = await resumeWithoutReceipt('codex')
      const plan =
        source === 'owner'
          ? await context.plan('release-chat', OWNER)
          : await context.launchUpdate?.('release-chat', AUTOMATION)

      expect
        .soft(plan?.providerInstructions?.text ?? '')
        .toContain('You are Release Manager, a bot that runs in Orca.')
      expect.soft(plan?.providerInstructions?.text ?? '').toContain('## Tools')
      expect.soft(plan?.providerInstructions?.text ?? '').toContain('## Rules')
    }
  )

  it('adds no recovery to a fresh Codex context whose launch delivery is already proven', async () => {
    const { context, bot, files } = home('codex')
    // Accepted-state fixture only; host/store tests must prove the actual start and receipt commit.
    context.launched(
      'release-chat',
      bot.id,
      FOLDER,
      {
        soul: files.get(join(FOLDER, 'SOUL.md')) ?? null,
        memory: files.get(join(FOLDER, 'MEMORY.md')) ?? null
      },
      true,
      HELD_BOT_RULES
    )

    expect(await context.plan('release-chat', OWNER)).toBeNull()
    expect(await context.launchUpdate?.('release-chat', AUTOMATION)).toBeNull()
  })

  it('keeps the Claude resume preamble and receipt-backed turn updates without Codex recovery', async () => {
    const { context, instructions } = await resumeWithoutReceipt('claude')

    expect(instructions).toContain('You are Release Manager, a bot that runs in Orca.')
    expect(instructions).toContain('## Tools')
    expect(instructions).toContain('## Rules')
    const owner = await context.plan('release-chat', OWNER)
    const automation = await context.launchUpdate?.('release-chat', AUTOMATION)
    expect(owner?.text ?? '').toContain('[Orca rules update:')
    expect(automation?.text ?? '').toContain('[Orca rules update:')
    expect(owner?.providerInstructions).toBeUndefined()
    expect(automation?.providerInstructions).toBeUndefined()
  })

  it.each([
    ['an owner edit made while idle', ['soul']],
    ['no edit', []]
  ] as const)(
    'names %s once after the same Codex chat resumes and repairs its instructions',
    async (_case, named) => {
      const { bot, fs, context, files } = home('codex')
      const record = {
        sessionId: 'release-chat',
        provider: 'codex' as const,
        location: { workspaceId: `folder:${bot.folderWorkspaceId}` },
        instructionsEachStart: false
      }
      await botSessionInstructions(
        context,
        [bot],
        { ...record, providerHandleChain: [] },
        FOLDER,
        null,
        fs
      )
      if (named.length > 0) {
        files.set(join(FOLDER, 'SOUL.md'), 'Write release notes and thank contributors.')
      }
      await botSessionInstructions(
        context,
        [bot],
        { ...record, providerHandleChain: [{ id: 'thread-without-bot-instructions' }] },
        FOLDER,
        null,
        fs
      )
      const snapshot = context.instructionSnapshot?.('release-chat')
      expect(snapshot).toBeTruthy()
      context.instructionsAccepted?.('release-chat', snapshot!.digest, true, snapshot!.baseline)

      const plan = await context.plan('release-chat', OWNER)
      expect(plan?.note ? (botContextNoteOf(plan.note)?.changed ?? []) : []).toEqual(named)
    }
  )
})
