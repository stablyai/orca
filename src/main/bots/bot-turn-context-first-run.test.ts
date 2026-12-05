// First run asks a new bot to write its SOUL.md; one already customized outside the chat must end
// it, or the turn's rules could have the bot replace the file (#52596).
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { BotHomeFilesystem } from './bot-home'
import { createBotMemoryRecord } from './bot-memory-record'
import { createBotTurnContext } from './bot-turn-context'
import type { BotFirstRun } from './bot-turn-context-types'
import { HELD_BOT_RULES, TAKEN } from './bot-turn-rules.test-fixture'

const FOLDER = '/home/me/.orca/bots/scout'
const SOUL = join(FOLDER, 'SOUL.md')
const RULES = '## First run\n\n- rules'

const said = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})

function harness(
  now: string | null,
  delivered: { soul: string | null; delivered: boolean },
  state: 'readable' | 'gone' | 'unreadable' = 'readable',
  endOutside?: (botId: string, sessionId: string) => Promise<void>
) {
  const files = new Map<string, string>([[join(FOLDER, 'MEMORY.md'), '']])
  if (state === 'readable') {
    files.set(SOUL, now ?? '')
  }
  const fs: Pick<BotHomeFilesystem, 'readText' | 'replaceText' | 'writeText'> &
    Partial<Pick<BotHomeFilesystem, 'statFile' | 'fileMissing'>> = {
    readText: async (path) => files.get(path) ?? null,
    replaceText: async () => false,
    writeText: async () => true,
    fileMissing: async () => state === 'gone',
    statFile: async (path) => (files.has(path) ? { size: 0, mtimeMs: 0 } : null)
  }
  const endedOutside: string[] = []
  const firstRun: BotFirstRun = {
    rules: (botId, sessionId) => (botId === 'bot-1' && sessionId === 'chat' ? RULES : null),
    endedOutside: async (botId, sessionId) => {
      endedOutside.push(`${botId}\0${sessionId}`)
      await endOutside?.(botId, sessionId)
    },
    ownerTurnEnded: async () => {}
  }
  const context = createBotTurnContext(
    fs,
    firstRun,
    undefined,
    undefined,
    createBotMemoryRecord(fs)
  )
  context.launched(
    'chat',
    'bot-1',
    FOLDER,
    { soul: delivered.soul, memory: null },
    delivered.delivered,
    HELD_BOT_RULES
  )
  const plan = () => {
    context.handedOver?.('chat', said('go'))
    return context.plan('chat', said('go'))
  }
  return { endedOutside, firstRun, plan, launchUpdate: () => context.launchUpdate?.('chat') }
}

describe('first run against an outside SOUL.md edit', () => {
  it('waits for the durable end before returning the turn plan', async () => {
    let releaseEnd: (() => void) | undefined
    let signalEndStarted: (() => void) | undefined
    const endStarted = new Promise<void>((resolve) => {
      signalEndStarted = resolve
    })
    let ended = false
    const run = harness(
      '82 lines of customized sections',
      { soul: 'Be brief.', delivered: true },
      'readable',
      async () => {
        signalEndStarted?.()
        await new Promise<void>((resolve) => {
          releaseEnd = resolve
        })
        ended = true
      }
    )
    let planned = false
    const plan = run.plan().then((result) => {
      planned = true
      return result
    })
    await endStarted
    expect(planned).toBe(false)
    releaseEnd?.()
    await plan
    expect(ended).toBe(true)
    expect(planned).toBe(true)
  })

  it('ends first run instead of sending its rules, and still tells the agent of the file', async () => {
    const run = harness('82 lines of customized sections', { soul: 'Be brief.', delivered: true })
    const plan = await run.plan()
    plan?.given(TAKEN)
    expect(plan?.text ?? '').toContain('SOUL.md was updated')
    expect(plan?.text ?? '').not.toContain(RULES)
    expect(run.endedOutside).toEqual(['bot-1\0chat'])
  })

  it('ends first run on a turn a launch update starts too, and tells the agent of the file', async () => {
    const run = harness('82 lines of customized sections', { soul: 'Be brief.', delivered: true })
    const plan = await run.launchUpdate()
    expect(plan?.text ?? '').not.toContain(RULES)
    expect(plan?.text ?? '').toContain('SOUL.md was updated')
    expect(run.endedOutside).toEqual(['bot-1\0chat'])
  })

  it('says of the file once, on the turn that told the agent', async () => {
    const run = harness('82 lines of customized sections', { soul: 'Be brief.', delivered: true })
    const plan = await run.launchUpdate()
    plan?.given(TAKEN)
    const later = await run.plan()
    expect(later?.text ?? '').not.toContain('SOUL.md was updated')
  })

  it('keeps the rules while SOUL.md is what the agent last saw', async () => {
    const run = harness('Be brief.', { soul: 'Be brief.', delivered: true })
    const plan = await run.plan()
    expect(plan?.text ?? '').toContain(RULES)
    expect(run.endedOutside).toEqual([])
  })

  it('keeps the rules when the launch never gave the agent the file', async () => {
    const run = harness('Be brief.', { soul: 'Be brief.', delivered: false })
    const plan = await run.plan()
    expect(plan?.text ?? '').toContain(RULES)
    expect(run.endedOutside).toEqual([])
  })

  it('keeps first run when SOUL.md cannot be read', async () => {
    const run = harness(null, { soul: 'Be brief.', delivered: true }, 'unreadable')
    const plan = await run.plan()
    expect(plan?.text ?? '').toContain(RULES)
    expect(plan?.text ?? '').not.toContain('SOUL.md was updated')
    expect(run.endedOutside).toEqual([])
  })

  it('ends first run when SOUL.md is gone', async () => {
    const run = harness(null, { soul: 'Be brief.', delivered: true }, 'gone')
    const plan = await run.plan()
    expect(plan?.text ?? '').not.toContain(RULES)
    expect(plan?.text ?? '').toContain('SOUL.md was updated')
    expect(run.endedOutside).toEqual(['bot-1\0chat'])
  })
})
