import { writeFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import {
  a,
  claudeImportSelectionCases,
  decodedItems,
  hidden,
  ids,
  row,
  stopHookFeedback,
  timestamp,
  u,
  setupClaudeImportFixture
} from './journal-claude-import.test-fixture'

const fixture = setupClaudeImportFixture()
const { prepare, snapshotRoots } = fixture

// Spawns real child + SDK worker across 23 oracle cases, including a >5 MiB precompact fixture.
it.each(claudeImportSelectionCases)(
  'projects the selected history for $name',
  async ({ rows, selected, name }) => {
    const prepared = await prepare(rows)
    const items = decodedItems(prepared)
    expect(ids(prepared)).toEqual(selected)
    if (name === 'duplicate') {
      expect(items[1]?.observedAt).toBe(1795168802000)
    } else if (name === 'trailing queue') {
      expect(items.at(-1)?.body).toMatchObject({
        blocks: [{ type: 'text', text: 'queued' }]
      })
    } else if (name === 'tool forks') {
      expect(items.at(-2)?.body).toMatchObject({
        blocks: [{ type: 'tool-result', editPatch: { hunks: [{ lines: ['-old', '+new'] }] } }]
      })
    }
  },
  30_000
)

it('retains on-branch Stop-hook feedback once between assistant and retry', async () => {
  const feedback = stopHookFeedback('feedback', 'a', 'Fix failing tests before stopping.')
  const retry = row('retry', 'feedback', 'assistant')
  const prepared = await prepare([u, a, feedback, retry])
  const items = decodedItems(prepared)
  expect(ids(prepared)).toEqual(['u', 'a', 'feedback', 'retry'])
  expect(items[2]?.body).toEqual({
    kind: 'message',
    role: 'system',
    blocks: [
      {
        type: 'text',
        text: 'Stop hook feedback: Fix failing tests before stopping.',
        presentation: 'hook-sent-back',
        tone: 'warning'
      }
    ]
  })
})

it.each([false, true])(
  'retains trailing Stop-hook feedback after the selected assistant',
  async (withProgress) => {
    const progress = withProgress ? [row('p', 'a', 'progress')] : []
    const feedback = stopHookFeedback('feedback', withProgress ? 'p' : 'a', 'Retry when ready.')
    const last = stopHookFeedback('last-feedback', 'feedback', 'Keep both warnings.')
    const prepared = await prepare([u, a, ...progress, feedback, last])
    expect(ids(prepared)).toEqual(['u', 'a', 'feedback', 'last-feedback'])
  }
)

it('preserves on-branch meta tool results and image sources in causal order', async () => {
  const tool = row('tool', 'u', 'assistant', {
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'call', name: 'Read', input: {} }]
    }
  })
  const result = row('result', 'tool', 'user', {
    isMeta: true,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'call', content: 'Read output' }]
    }
  })
  const image = row('image', 'result', 'user', {
    isMeta: true,
    message: { role: 'user', content: '[Image: source: /workspace/image.png]' }
  })
  const prepared = await prepare([u, tool, result, image, row('after', 'image', 'assistant')])
  expect(ids(prepared)).toEqual(['u', 'tool', 'result', 'image', 'after'])
  expect(decodedItems(prepared)[2]?.body).toMatchObject({
    role: 'tool',
    blocks: [{ type: 'tool-result' }]
  })
})

it('excludes off-branch Stop-hook feedback and unrelated isMeta user rows', async () => {
  const offBranchAssistant = row('off-a', 'u', 'assistant')
  const offBranchFeedback = stopHookFeedback('off-feedback', 'off-a', 'Abandoned branch warning.')
  const offBranchRetry = row('off-retry', 'off-feedback', 'assistant')
  const deadEndFeedback = stopHookFeedback('dead-end-feedback', 'a', 'Dead-end branch warning.')
  const unrelatedMeta = row('meta-note', 'a', 'user', {
    isMeta: true,
    message: {
      role: 'user',
      content: [{ type: 'text', text: 'Unrelated meta caveat.' }]
    }
  })
  const retry = row('retry', 'meta-note', 'assistant')
  const trailingUnrelatedMeta = { ...unrelatedMeta, uuid: 'trailing-note', parentUuid: 'retry' }
  const prepared = await prepare([
    u,
    offBranchAssistant,
    offBranchFeedback,
    offBranchRetry,
    row('cycle-progress', 'cycle-feedback', 'progress'),
    stopHookFeedback('cycle-feedback', 'cycle-progress', 'Malformed parent cycle.'),
    a,
    deadEndFeedback,
    unrelatedMeta,
    retry,
    trailingUnrelatedMeta
  ])
  expect(ids(prepared)).toEqual(['u', 'a', 'retry'])
})

it('keeps the normalized voice turn at the end of an unterminated transcript', async () => {
  const voice = row('voice', 'a', 'system', {
    subtype: 'voice_call_talk',
    content: 'spoken prompt',
    origin: { kind: 'voice-call' }
  })
  await writeFile(fixture.source, [u, a, voice].map((entry) => JSON.stringify(entry)).join('\n'))
  const prepared = await prepare()
  const items = decodedItems(prepared)
  expect(ids(prepared)).toEqual(['u', 'a', 'voice'])
  expect(items.at(-1)?.body).toMatchObject({
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'spoken prompt' }]
  })
})

it('uses selected host tool blocks from the last snapshot record', async () => {
  const invocation = row('a', 'u', 'assistant', {
    hostHiddenToolUseIds: ['parent-tool'],
    message: {
      ...a.message,
      content: [
        ...a.message.content,
        { type: 'tool_use', id: 'parent-tool', name: 'Agent', input: {} }
      ]
    }
  })
  const host = {
    type: 'host-row',
    rowUuid: 'host',
    ranByToolUseId: 'parent-tool',
    timestamp,
    block: { type: 'tool_use', id: 'child-tool', name: 'Read', input: {} }
  }
  await writeFile(
    fixture.source,
    [u, invocation, host].map((entry) => JSON.stringify(entry)).join('\n')
  )
  const prepared = await prepare()
  const items = decodedItems(prepared)
  expect(ids(prepared)).toEqual(['u', 'a', 'host'])
  expect(items[1]?.body).toMatchObject({ blocks: [{ type: 'text', text: 'a' }] })
  expect(items[2]?.body).toMatchObject({
    kind: 'tool-call',
    callId: 'child-tool',
    name: 'Read'
  })
})

it('excludes trailing sidechain Stop-hook feedback directly or through an intermediate sidechain row', async () => {
  const directSidechain = {
    ...stopHookFeedback('sidechain-direct', 'a', 'Direct sidechain warning.'),
    isSidechain: true
  }
  const intermediateSidechain = row('sidechain-mid', 'a', 'progress', { isSidechain: true })
  const chainedSidechain = {
    ...stopHookFeedback('sidechain-chained', 'sidechain-mid', 'Chained sidechain warning.'),
    isSidechain: true
  }
  const chainedNonSidechain = stopHookFeedback(
    'through-sidechain',
    'sidechain-mid',
    'Through sidechain intermediate.'
  )
  const mainFeedback = stopHookFeedback('main-feedback', 'a', 'Main branch warning.')
  const prepared = await prepare([
    u,
    a,
    directSidechain,
    intermediateSidechain,
    chainedSidechain,
    chainedNonSidechain,
    mainFeedback
  ])
  expect(ids(prepared)).toEqual(['u', 'a', 'main-feedback'])
})

it('keeps causal parent-before-child order for trailing meta rows after duplicate UUID updates', async () => {
  const m1 = stopHookFeedback('m1', 'a', 'First warning.')
  const m2 = stopHookFeedback('m2', 'm1', 'Second warning.')
  const m1Updated = stopHookFeedback('m1', 'a', 'Updated first warning.')
  const prepared = await prepare([u, a, m1, m2, m1Updated])
  const items = decodedItems(prepared)
  expect(ids(prepared)).toEqual(['u', 'a', 'm1', 'm2'])
  expect(items[2]?.body).toMatchObject({
    blocks: [{ text: 'Stop hook feedback: Updated first warning.' }]
  })
})

it('refuses Q2 empty selection and cleans up its snapshot', async () => {
  await expect(prepare([u, hidden, row('sys', 'hidden', 'system')])).rejects.toThrow(
    'The saved conversation could not be read.'
  )
  expect(await snapshotRoots()).toEqual([])
})
