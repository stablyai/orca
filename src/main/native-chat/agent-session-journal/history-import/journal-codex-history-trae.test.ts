import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { writeCodexHistoryFixture } from './codex-history-test-fixture'
import { prepareLegacyTranscriptImport } from './journal-legacy-import'

const PARENT = '01a17c7f-6f58-7a73-b87a-a8702ff2da17'
const CHILD = '01a17c81-30d1-72f0-b84e-002ddfe6fd47'
let root: string
beforeEach(async () => {
  const account = await mkdtemp(join(tmpdir(), 'orca-trae-lineage-'))
  root = join(account, 'sessions')
  await mkdir(root)
})
afterEach(async () => {
  await rm(dirname(root), { recursive: true, force: true })
})

it('imports a TRAE segmented fork only from its selected CLI store', async () => {
  const parent = await writeCodexHistoryFixture(root, PARENT, ['earlier discussion'])
  const child = await writeCodexHistoryFixture(root, CHILD, ['current task'], parent.position)
  const result = await prepareLegacyTranscriptImport({
    agent: 'trae',
    sessionId: CHILD,
    options: {
      filePath: child.filePath,
      source: { providerSessionId: CHILD, workspaceCwd: '/workspace', conversationStore: root }
    }
  })
  expect(result.ok && result.items.map((item) => item.body)).toMatchObject([
    { blocks: [{ text: 'earlier discussion' }] },
    { blocks: [{ text: 'earlier discussion answer' }] },
    { blocks: [{ text: 'current task' }] },
    { blocks: [{ text: 'current task answer' }] }
  ])
})

it('keeps complete TRAE conversation text instead of clipping it to a tool preview', async () => {
  const parent = await writeCodexHistoryFixture(root, PARENT, [`${'a'.repeat(20000)}MESSAGE_END`])
  const child = await writeCodexHistoryFixture(root, CHILD, ['latest request'], parent.position)
  const result = await prepareLegacyTranscriptImport({
    agent: 'trae',
    sessionId: CHILD,
    options: {
      filePath: child.filePath,
      source: { providerSessionId: CHILD, workspaceCwd: '/workspace', conversationStore: root }
    }
  })
  expect(result.ok).toBe(true)
  if (!result.ok) {
    return
  }
  const first = result.items.find((item) => item.body.kind === 'message')?.body
  expect(
    first?.kind === 'message' &&
      first.blocks[0]?.type === 'text' &&
      first.blocks[0].text.endsWith('MESSAGE_END')
  ).toBe(true)
})
