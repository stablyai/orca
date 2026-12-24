import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  claudePrompt,
  claudeRow,
  claudeTurn,
  TEST_PROVIDER
} from '../claude/transcripts/claude-at-rest-history.test-fixture'
import { catchUpClaudeTranscript } from '../claude/transcripts/claude-transcript-catch-up'
import { createAtRestHistorySink } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { refreshOpenStructuredAgentSessionAtRestHistory } from '../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-refresh'
import { HOST_TEST_SESSION as SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { StructuredAgentSessionEventSink } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionGoneRun } from '../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { claudeAndCodexDeclared } from '../native-chat/agent-session-wire/providers/testing/structured-agent-session-adapter-router.test-fixture'
import { createBotContextRig } from './bot-context-rig.test-fixture'

const SOUL = '# Pip\n\nKeep status updates to three lines.'
const WORDS = 'work on this'

let chat: Awaited<ReturnType<typeof createBotContextRig>>
let dir = ''

const boundary = (trigger: 'auto' | 'manual', after: string) =>
  claudeRow('c1', null, 20, {
    logicalParentUuid: after,
    type: 'system',
    subtype: 'compact_boundary',
    content: 'Compacted',
    compactMetadata: { trigger, preTokens: 39_559 }
  })
// The captured shape of a /compact typed in a terminal: summary, command, then its output.
const terminalCompact = [
  boundary('manual', 'd0'),
  {
    ...claudePrompt(
      's1',
      'c1',
      20,
      'This session is being continued from a previous conversation.'
    ),
    isCompactSummary: true,
    isVisibleInTranscriptOnly: true
  },
  claudePrompt('m1', 's1', 19, '<command-name>/compact</command-name>'),
  claudePrompt('o1', 'm1', 21, '<local-command-stdout>Compacted</local-command-stdout>')
]
const outside = claudeTurn('1', 'd0', 10, 'Outside', 'Outside reply')

const importTranscript = (sink: StructuredAgentSessionEventSink) =>
  catchUpClaudeTranscript({
    sessionId: SESSION,
    providerSessionId: TEST_PROVIDER,
    leafUuid: 'a0',
    claudeConfigDir: dir,
    transcriptPath: join(dir, 'transcript.jsonl'),
    skipEmptyCommit: true,
    sink
  })

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-imported-compaction-'))
  chat = await createBotContextRig({
    soul: SOUL,
    memory: '- 2026-11-01 canary runs on Tuesdays'
  })
  await chat.send()
  chat.bot.name = 'Pipkin'
  expect(await chat.send()).toContain('Pipkin')
  expect(await chat.send()).toBe(WORDS)
})

afterEach(async () => {
  await chat.rig.dispose()
  await rm(dir, { recursive: true, force: true })
})

const writeTranscript = (rows: readonly Record<string, unknown>[]) =>
  writeFile(
    join(dir, 'transcript.jsonl'),
    `${[...claudeTurn('0', null, 0, 'First', 'First reply'), ...rows].map((row) => JSON.stringify(row)).join('\n')}\n`
  )

const contextNotes = async () => {
  const page = await chat.rig.host.history({ sessionId: SESSION, direction: 'tail' })
  return page.ok
    ? page.page.items.filter(({ body }) => 'botContext' in body && body.botContext).length
    : -1
}

const cases = [
  [
    'an automatic compaction',
    [...outside, boundary('auto', 'd1'), ...claudeTurn('2', 'c1', 30, 'On', 'Yes')],
    true
  ],
  ['a /compact that leaves no row', terminalCompact, true],
  ['no compaction', outside, false],
  [
    "a helper's compaction",
    [...outside, { ...boundary('auto', 'd1'), isSidechain: true, parent_tool_use_id: 'task-1' }],
    false
  ]
] as const

it.each(cases)('imported live: %s', async (_name, rows, resends) => {
  await writeTranscript(rows)
  expect(await importTranscript(chat.rig.providerEvents())).toBe(true)
  const next = await chat.send()
  expect(next.includes(SOUL)).toBe(resends)
  expect(next.includes('Your name is Pipkin.')).toBe(resends)
  expect(next.includes('canary runs on Tuesdays')).toBe(resends)
  expect(await chat.send()).toBe(WORDS)
  expect(await contextNotes()).toBe(0)
})

it.each(cases)('imported at rest after a restart: %s', async (_name, rows, resends) => {
  await writeTranscript(rows)
  await chat.rig.host.sleepWorkspace(chat.rig.store.getRecord(SESSION)!.location.workspaceId)
  await chat.restart()
  await chat.rig.host.history({ sessionId: SESSION, direction: 'tail' })
  const { deps, sessions } = chat.rig.host.collaboratorsForTests()
  const agents = claudeAndCodexDeclared()
  const imported = vi.fn(async (input: StructuredAgentSessionGoneRun) => {
    expect(await importTranscript(createAtRestHistorySink(input))).toBe(true)
  })
  agents.registration('claude')!.adapter.reconcileAtRestHistory = imported
  await refreshOpenStructuredAgentSessionAtRestHistory(
    { deps: { ...deps, agents }, sessions, isStarting: () => false },
    SESSION
  )
  await expect(imported.mock.results[0]?.value).resolves.toBeUndefined()
  expect(chat.keys() === undefined).toBe(resends)
  const next = await chat.send()
  expect(next.includes(SOUL)).toBe(resends)
  expect(next.includes('Your name is Pipkin.')).toBe(resends)
  expect(await chat.send()).toBe(WORDS)
  expect(await contextNotes()).toBe(0)
})
