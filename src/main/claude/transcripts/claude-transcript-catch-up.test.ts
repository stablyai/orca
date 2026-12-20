import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionJournalIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import { readTestJournalItems } from '../../native-chat/agent-session-journal/journal-observation.test-support'
import { createTrackedJournalOpener } from '../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { createDeferredStructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { testEventSinkLogging } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { catchUpClaudeTranscript } from './claude-transcript-catch-up'

const transcriptReads = vi.hoisted(() => ({ bytes: 0 }))

// Counts the bytes each open reads from the transcript.
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  const open: typeof fs.open = async (...args) => {
    const handle = await fs.open(...args)
    if (String(args[0]).endsWith('.jsonl')) {
      const read = handle.read.bind(handle)
      Object.defineProperty(handle, 'read', {
        value: async (...readArgs: Parameters<typeof read>) => {
          const result = await read(...readArgs)
          transcriptReads.bytes += result.bytesRead
          return result
        }
      })
    }
    return handle
  }
  return { ...fs, default: { ...fs, open }, open }
})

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
function turn(index: number, parentUuid: string, bytes = 0) {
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
      message: {
        id: `msg_${index}`,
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
    /** Reopen in Chat from `leafUuid`: what it caught up, the leaf it moved to, and bytes it read. */
    reopen: async (leafUuid: string) => {
      transcriptReads.bytes = 0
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
      return { covered, leaf: advanced ?? leafUuid, read: transcriptReads.bytes }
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
    '(continued-outside-partial)',
    ...window
  ])

  // The next open reads back only to the window's last (1 MiB) row, not the 16 MiB budget again.
  await session.append(turn(41, parent).lines)
  const next = await session.reopen(opened.leaf)
  expect(next.covered).toBe(true)
  expect(next.read).toBeLessThan(2 * MiB)
  expect(await session.texts()).toEqual([
    'user:ask 0',
    'assistant:answer 0',
    '(continued-outside-partial)',
    ...window,
    '(continued-outside)',
    'user:ask 41',
    'assistant:answer 41'
  ])
})
