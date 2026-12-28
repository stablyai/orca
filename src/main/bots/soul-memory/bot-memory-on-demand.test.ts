import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  withOpenedAgentSessionInstructionsKey,
  withCompactedAgentSessionContext,
  withoutAgentSessionInstructionsKey
} from '../../runtime/agent-session/records/agent-session-instructions-receipt'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  encodeAgentSessionRecord,
  decodePersistedAgentSessionRecord
} from '#shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { expect, it } from 'vitest'
import { commitAgentSessionRewindCompletion } from '../../runtime/agent-session/records/agent-session-rewind-completion'
import { botMemoryOnDemand, botMemoryGuide } from './bot-memory-on-demand'
import { buildBotPreamble } from '../turns/bot-preamble'
import {
  botTurnHomeUpdate,
  clearedBotTurnFiles,
  launchedBotTurnGiven
} from '../turns/bot-turn-given'

it('keeps fact bodies out of opted-in launches, edits and post-compaction resends', () => {
  const soul = 'My bot\r\n<!-- orca:memory-on-demand -->\r\n'
  const files = { soul, memory: '## Travel\n- private destination' }
  const bot = { name: 'Example', agent: 'codex' as const, ...files }
  expect(buildBotPreamble({ ...bot, soul: null })).toContain('private destination')
  const prompt = buildBotPreamble(bot)
  expect(prompt).toContain('## Travel')
  expect(prompt).not.toContain('private destination')

  const entry = launchedBotTurnGiven({
    botId: 'example',
    folder: '.',
    files,
    delivered: true,
    memoryRecord: 0,
    skillProjects: null,
    prior: undefined,
    resumed: false,
    orcaRules: {
      block: '',
      name: bot.name,
      agent: bot.agent,
      delivered: true,
      recorded: null,
      rebuilt: false
    }
  })
  const topic = (text: string) => new Map([['trip.md', { fingerprint: text, text }]])
  const changed = { ...files, memory: '## Trips\n- private hotel' }
  for (const state of [entry, { ...entry, ...clearedBotTurnFiles(entry) }]) {
    const update = botTurnHomeUpdate(
      { ...state, topics: topic('- private train') },
      changed,
      topic('- private flight'),
      1,
      true
    )
    const notice = update.updates.join('\n')
    expect(notice).toContain('## Trips')
    expect(notice).toContain('trip.md')
    expect(notice).not.toContain('private')
    const next = { ...state, ...update.given() }
    expect(
      botTurnHomeUpdate(next, changed, topic('- private flight'), 1, true).updates.every(
        (x) => x === null
      )
    ).toBe(true)
  }
})

it('only opts in outside Markdown fences', () => {
  const marker = '<!-- orca:memory-on-demand -->'
  const example = ['~~~md', marker, '~~~', '````', '```', marker, '````'].join('\r\n')
  expect(botMemoryOnDemand(example)).toBe(false)
  expect(botMemoryOnDemand([example, marker].join('\r\n'))).toBe(true)
})

it('excludes fenced code lines from the MEMORY.md heading index', () => {
  const fencedComments = Array.from({ length: 12 }, (_, i) => `# comment ${i + 1}`).join('\n')
  const memory = [
    '```sh',
    fencedComments,
    '```',
    '~~~md',
    '## fenced heading',
    '~~~',
    '    ## Code',
    '   ## Real Topic',
    '- private note'
  ].join('\n')
  const guide = botMemoryGuide(memory)
  expect(guide).toContain('## Real Topic')
  expect(guide).not.toContain('## Code')
  expect(guide).not.toContain('# comment 1')
  expect(guide).not.toContain('## fenced heading')
  expect(guide).not.toContain('private note')
})

it('preserves memoryOnDemand on same-chat resume even if SOUL.md cannot be read', () => {
  const soul = 'My bot\n<!-- orca:memory-on-demand -->\n'
  const memory = '## Travel\n- private destination'
  const orcaRules = {
    block: '',
    name: 'Example',
    agent: 'codex' as const,
    delivered: true,
    recorded: 'rules-key',
    rebuilt: false
  }
  const initial = launchedBotTurnGiven({
    botId: 'example',
    folder: '.',
    files: { soul, memory },
    delivered: true,
    memoryRecord: 0,
    skillProjects: null,
    prior: undefined,
    resumed: false,
    orcaRules
  })
  const resume = {
    botId: 'example',
    folder: '.',
    files: { soul: null, memory },
    delivered: false,
    memoryRecord: 0,
    skillProjects: null,
    prior: initial,
    resumed: true,
    orcaRules: { ...orcaRules, delivered: false }
  }
  const resumed = launchedBotTurnGiven(resume)
  expect(resumed.memoryOnDemand).toBe(true)
  expect(resumed.memoryText).toBeNull()

  const changed = { soul, memory: '## Trips\n- private hotel' }
  const notice = botTurnHomeUpdate(resumed, changed, new Map(), 1, true).updates.join('\n')
  expect(notice).toContain('## Trips')
  expect(notice).not.toContain('private hotel')

  const record = { ...agentSessionRecordFixture(), botContextKeys: initial.launchedHomeKeys }
  for (const saved of [record, withCompactedAgentSessionContext(record)]) {
    const stored = decodePersistedAgentSessionRecord(encodeAgentSessionRecord(saved)).record
    const restarted = launchedBotTurnGiven({
      ...resume,
      prior: undefined,
      recordedKeys: stored.botContextKeys
    })
    const update = botTurnHomeUpdate(restarted, changed, new Map(), 1, true).updates.join('\n')
    expect(update).toContain('## Trips')
    expect(update).not.toContain('private hotel')
  }

  const fresh = launchedBotTurnGiven({
    botId: 'example',
    folder: '.',
    files: { soul: null, memory },
    delivered: true,
    memoryRecord: 0,
    skillProjects: null,
    prior: initial,
    resumed: false,
    orcaRules
  })
  expect(fresh.memoryOnDemand).toBe(false)
})

it.each([true, false])(
  'persists a legacy resume choice (%s) without acknowledging unseen edits',
  (mode) => {
    const prior = { soul: 'old-soul', memory: 'old-memory' }
    const launch = {
      key: 'rules',
      rebuilt: false,
      botContextKeys: { memoryOnDemand: mode, memory: 'unseen' }
    }
    const opened = { origin: 'resumed' as const }
    const saved = withOpenedAgentSessionInstructionsKey(
      { ...agentSessionRecordFixture(), botContextKeys: prior },
      launch,
      opened
    )
    expect(saved.botContextKeys).toEqual({ ...prior, memoryOnDemand: mode })
    const changed = { ...launch, botContextKeys: { memoryOnDemand: !mode } }
    expect(withOpenedAgentSessionInstructionsKey(saved, changed, opened).botContextKeys).toEqual(
      saved.botContextKeys
    )
  }
)

it('retains just the memory mode when rewinding the same thread', () => {
  const rewind = {
    operationId: 'op',
    callerKey: 'caller',
    itemId: 'item',
    expectedEpoch: 'e',
    phase: 'provider-succeeded' as const
  }
  const record = {
    ...agentSessionRecordFixture(),
    rewind,
    botContextKeys: { memoryOnDemand: true, memory: 'stale' }
  }
  const records = new Map<string, AgentSessionRecord>([[record.sessionId, record]])
  commitAgentSessionRewindCompletion(
    {
      records,
      operations: new Map(),
      retiredClaimKeys: [],
      unreadableRecords: new Map(),
      sessionTabs: null
    },
    record.sessionId,
    record.lease.runtimeFence,
    rewind,
    { epoch: 'next', sequence: 1 }
  )
  expect(records.get(record.sessionId)?.botContextKeys).toEqual({ memoryOnDemand: true })
})

it.each([true, false])(
  'distinguishes compaction after a rules update from a fresh context (on-demand: %s)',
  (selected) => {
    const marker = '<!-- orca:memory-on-demand -->'
    const memory = '## Travel\n- private destination'
    const launch = {
      botId: 'example',
      folder: '.',
      memoryRecord: 0,
      skillProjects: null,
      files: { soul: selected ? marker : null, memory },
      orcaRules: {
        block: '',
        name: 'Example',
        agent: 'codex' as const,
        delivered: true,
        recorded: 'updated',
        rebuilt: false
      }
    }
    const prior = launchedBotTurnGiven({
      ...launch,
      delivered: true,
      resumed: false,
      prior: undefined
    })
    const record = {
      ...agentSessionRecordFixture(),
      openedInstructionsKey: 'original',
      instructionsKey: 'updated',
      botContextKeys: prior.launchedHomeKeys
    }
    const resume = (saved: AgentSessionRecord) =>
      launchedBotTurnGiven({
        ...launch,
        delivered: false,
        resumed: true,
        prior: { ...prior, ...clearedBotTurnFiles(prior) },
        files: { soul: selected ? null : marker, memory },
        orcaRules: {
          ...launch.orcaRules,
          delivered: false,
          recorded: saved.instructionsKey ?? null
        },
        recordedKeys: saved.botContextKeys
      })
    const compacted = withCompactedAgentSessionContext(record)
    expect(compacted.instructionsKey).toBeUndefined()
    expect(resume(compacted).memoryOnDemand).toBe(selected)
    expect(resume(withoutAgentSessionInstructionsKey(record)).memoryOnDemand).toBe(!selected)
  }
)
