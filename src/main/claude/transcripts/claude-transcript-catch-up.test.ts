import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionJournalIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import { readTestJournalItems } from '../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { createTrackedJournalOpener } from '../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { createDeferredStructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { testEventSinkLogging } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'

const SESSION = 'session-claude-catch-up'
const PROVIDER = '96fb6fb8-9a80-4a86-8aaf-9b071df5050b'
const MiB = 1024 * 1024
const journals = createTrackedJournalOpener()
const roots: string[] = []

afterAll(async () => {
  await journals.closeAll()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

const line = (row: Record<string, unknown>) => `${JSON.stringify(row)}\n`

/** A completed turn of about `bytes`; its last row is the leaf a chat saves at the turn's end. */
function turn(index: number, parentUuid: string, bytes = 0, gatewayId?: string) {
  const base = { sessionId: PROVIDER, isSidechain: false, timestamp: '2026-11-09T01:00:00.000Z' }
  const rows = [
    {
      ...base,
      type: 'user',
      uuid: `u-${index}`,
      parentUuid,
      message: { role: 'user', content: `ask ${index}` }
    },
    {
      ...base,
      type: 'assistant',
      uuid: `a-${index}`,
      parentUuid: `u-${index}`,
      ...(gatewayId ? { apiBlockIndex: 0 } : {}),
      message: {
        id: gatewayId ?? `msg_${index}`,
        role: 'assistant',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: `answer ${index}` }]
      }
    },
    {
      ...base,
      type: 'system',
      subtype: 'turn_duration',
      uuid: `d-${index}`,
      parentUuid: `a-${index}`,
      padding: 'x'.repeat(bytes)
    }
  ]
  return { lines: rows.map(line).join(''), leaf: `d-${index}` }
}

async function chat() {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-catch-up-'))
  roots.push(root)
  const bucket = join(root, 'claude', 'projects', '-work-project')
  await mkdir(bucket, { recursive: true })
  const transcript = join(bucket, `${PROVIDER}.jsonl`)
  await writeFile(
    transcript,
    line({ type: 'system', subtype: 'init', uuid: 'root', sessionId: PROVIDER })
  )
  const journal = await journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle(PROVIDER, null)
    } satisfies AgentSessionJournalIdentity,
    stateDirectory: join(root, 'state')
  })
  const deferred = createDeferredStructuredAgentSessionEventSink(testEventSinkLogging(SESSION))
  deferred.bind({ journal, fence: 1, publish: () => {} })
  return {
    append: (lines: string) => appendFile(transcript, lines),
    /** Reopen in Chat from `leafUuid`: what it caught up and the leaf it moved to. */
    reopen: async (leafUuid: string) => {
      let advanced: string | undefined
      const covered = await catchUpClaudeTranscript({
        sessionId: SESSION,
        providerSessionId: PROVIDER,
        leafUuid,
        claudeConfigDir: join(root, 'claude'),
        cwd: '/work/project',
        sink: deferred.sink,
        newestWindow: (leaf) => {
          advanced = leaf
        }
      })
      await deferred.drained()
      return { covered, leaf: advanced ?? leafUuid }
    },
    texts: async () =>
      (await readTestJournalItems(journal)).flatMap((item) => {
        if (item.body.kind === 'message') {
          const text = item.body.blocks.map((block) => (block.type === 'text' ? block.text : ''))
          return [`${item.body.role}:${text.join('')}`]
        }
        return item.body.kind === 'status' && item.body.presentation
          ? [`(${item.body.presentation})`]
          : []
      })
  }
}

it('shows the newest outside turns under a divider when they exceed the tail budget, then reads on from them', async () => {
  const session = await chat()
  const first = turn(0, 'root')
  await session.append(first.lines)
  expect((await session.reopen('root')).covered).toBe(true)
  let parent = first.leaf
  // 40 MiB written in the terminal after the chat's saved leaf, past the 16 MiB a catch-up reads.
  for (let index = 1; index <= 40; index += 1) {
    const outside = turn(index, parent, MiB)
    await session.append(outside.lines)
    parent = outside.leaf
  }

  const opened = await session.reopen(first.leaf)
  expect(opened).toMatchObject({ covered: true, leaf: 'd-40' })
  const window = Array.from({ length: 15 }, (_, offset) => [
    `user:ask ${26 + offset}`,
    `assistant:answer ${26 + offset}`
  ]).flat()
  expect(await session.texts()).toEqual([
    'user:ask 0',
    'assistant:answer 0',
    '(continued-outside)',
    ...window
  ])

  // The next open reads on from the window's last row.
  await session.append(turn(41, parent).lines)
  expect((await session.reopen(opened.leaf)).covered).toBe(true)
  expect(await session.texts()).toEqual([
    'user:ask 0',
    'assistant:answer 0',
    '(continued-outside)',
    ...window,
    '(continued-outside)',
    'user:ask 41',
    'assistant:answer 41'
  ])
})

it('never lands outside turns below a newer turn the chat already holds', async () => {
  const session = await chat()
  const first = turn(0, 'root')
  await session.append(first.lines)
  await session.reopen('root')
  let parent = first.leaf
  for (let index = 1; index <= 20; index += 1) {
    const outside = turn(index, parent, MiB)
    await session.append(outside.lines)
    parent = outside.leaf
  }
  // Sent here after a missed catch-up: saved, while the resume leaf stayed at the first turn.
  await session.append(turn(21, parent).lines)
  await session.reopen(parent)
  await session.append(turn(22, 'd-21').lines)

  expect(await session.reopen(first.leaf)).toEqual({ covered: true, leaf: 'd-22' })
  expect(await session.texts()).toEqual([
    'user:ask 0',
    'assistant:answer 0',
    '(continued-outside)',
    'user:ask 21',
    'assistant:answer 21',
    'user:ask 22',
    'assistant:answer 22'
  ])
})

it.each([
  ['a hidden delivery', { isMeta: true, origin: { kind: 'task' } }],
  ['a hidden row of unknown origin', { isMeta: true }]
])('never lands outside turns below the reply to %s the chat already holds', async (_, hidden) => {
  const session = await chat()
  const first = turn(0, 'root')
  await session.append(first.lines)
  await session.reopen('root')
  await session.append(turn(1, first.leaf, 17 * MiB).lines)
  await session.append(turn(2, 'd-1').lines)
  const [prompt, reply, end] = turn(3, 'd-2').lines.trimEnd().split('\n')
  const delivery = { ...JSON.parse(prompt), ...hidden }
  await session.append(`${line(delivery)}${reply}\n${end}\n`)
  // Its reply was saved here after a missed catch-up; the hidden row itself is never shown.
  await session.reopen('d-2')

  expect(await session.reopen(first.leaf)).toEqual({ covered: true, leaf: 'd-3' })
  expect(await session.texts()).toEqual([
    'user:ask 0',
    'assistant:answer 0',
    '(continued-outside)',
    'assistant:answer 3'
  ])
})

it('says so when the terminal rewound to a new first turn and the read stops before the saved leaf', async () => {
  const session = await chat()
  const first = turn(0, 'root')
  await session.append(first.lines)
  await session.reopen('root')
  await session.append(turn(1, first.leaf, 17 * MiB).lines)
  await session.append(turn(2, '').lines)

  expect(await session.reopen(first.leaf)).toEqual({ covered: true, leaf: 'd-2' })
  expect(await session.texts()).toEqual([
    'user:ask 0',
    'assistant:answer 0',
    '(continued-outside-rewound)',
    'user:ask 2',
    'assistant:answer 2'
  ])
})

it('keeps the newest turns when thousands of progress rows sit between and after them', async () => {
  const session = await chat()
  const first = turn(0, 'root')
  await session.append(first.lines)
  await session.reopen('root')
  await session.append(turn(1, first.leaf, 17 * MiB).lines)
  await session.append(turn(2, 'd-1').lines)
  const progress = (prefix: string, parentOf: (index: number) => string) =>
    Array.from({ length: 9_000 }, (_, index) =>
      line({ type: 'progress', uuid: `${prefix}-${index}`, parentUuid: parentOf(index) })
    ).join('')
  // Older Claude versions link progress rows into the chain; newer ones leave them beside it.
  await session.append(progress('linked', (index) => (index ? `linked-${index - 1}` : 'd-2')))
  await session.append(turn(3, 'linked-8999').lines)
  await session.append(progress('loose', () => 'd-3'))

  expect(await session.reopen(first.leaf)).toEqual({ covered: true, leaf: 'd-3' })
  expect(await session.texts()).toEqual([
    'user:ask 0',
    'assistant:answer 0',
    '(continued-outside)',
    'user:ask 2',
    'assistant:answer 2',
    'user:ask 3',
    'assistant:answer 3'
  ])
})

it('keeps a saved reply when a gateway answers every message with the same id', async () => {
  const session = await chat()
  const first = turn(0, 'root', 0, 'msg_gw')
  await session.append(first.lines)
  await session.reopen('root')
  let parent = first.leaf
  for (let index = 1; index <= 20; index += 1) {
    const outside = turn(index, parent, MiB, 'msg_gw')
    await session.append(outside.lines)
    parent = outside.leaf
  }

  expect(await session.reopen(first.leaf)).toEqual({ covered: true, leaf: parent })
  const texts = await session.texts()
  expect(texts.slice(0, 2)).toEqual(['user:ask 0', 'assistant:answer 0'])
  expect(texts.at(-1)).toBe('assistant:answer 20')
  const shown = texts.filter((text) => text.startsWith('assistant:'))
  expect(new Set(shown).size).toBe(shown.length)
})

it('adds one outside reply that reuses a saved message id, once, and keeps the saved reply', async () => {
  const session = await chat()
  const first = turn(0, 'root')
  await session.append(first.lines)
  await session.reopen('root')
  await session.append(turn(1, first.leaf, 17 * MiB).lines)
  const held = turn(2, 'd-1', 0, 'msg_gw')
  await session.append(held.lines)
  await session.reopen(first.leaf)
  await session.append(turn(3, held.leaf, 0, 'msg_gw').lines)

  // The new turn alone, the same stretch again, then the newest window with both replies.
  for (const leaf of [held.leaf, held.leaf, first.leaf]) {
    expect((await session.reopen(leaf)).covered).toBe(true)
    expect(await session.texts()).toEqual([
      'user:ask 0',
      'assistant:answer 0',
      '(continued-outside)',
      'user:ask 2',
      'assistant:answer 2',
      '(continued-outside)',
      'user:ask 3',
      'assistant:answer 3'
    ])
  }
})
