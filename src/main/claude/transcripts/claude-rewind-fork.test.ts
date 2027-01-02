import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readClaudePromptParentUuid } from './claude-rewind-fork'

const SOURCE = '11111111-1111-4111-8111-111111111111'
const BUCKET = '-Users-someone-project'
let root = ''

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function row(type: 'user' | 'assistant', uuid: string, parentUuid: string | null) {
  return {
    type,
    uuid,
    parentUuid,
    sessionId: SOURCE,
    isSidechain: false,
    cwd: '/Users/someone/project',
    timestamp: '2026-12-11T17:00:00.000Z',
    message:
      type === 'user'
        ? { role: 'user', content: uuid }
        : { id: `msg_${uuid}`, role: 'assistant', content: [{ type: 'text', text: uuid }] }
  }
}

it('cuts a /compact ahead of its boundary, and a later prompt after it', async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-claude-rewind-'))
  await mkdir(join(root, 'projects', BUCKET), { recursive: true })
  const local = (uuid: string, parentUuid: string, content: string, isMeta = false) => ({
    ...row('user', uuid, parentUuid),
    isMeta,
    message: { role: 'user', content }
  })
  // The order Claude Code 2.1.357 saves a manual compaction in: boundary and summary first.
  const rows = [
    row('user', 'u1', null),
    row('assistant', 'a1', 'u1'),
    {
      type: 'system',
      subtype: 'compact_boundary',
      uuid: 'b1',
      parentUuid: null,
      logicalParentUuid: 'a1',
      isSidechain: false,
      sessionId: SOURCE
    },
    { ...local('s1', 'b1', 'Summary'), isCompactSummary: true },
    local('c0', 's1', '<local-command-caveat>Caveat</local-command-caveat>', true),
    local('c1', 'c0', '<command-name>/compact</command-name>'),
    local('o1', 'c1', '<local-command-stdout>Compacted</local-command-stdout>'),
    row('user', 'u2', 'o1'),
    row('assistant', 'a2', 'u2'),
    // A second /compact that compacted nothing keeps the first boundary behind it.
    local('c2', 'a2', '<command-name>/compact</command-name>'),
    // A boundary that doesn't say what it continues.
    { type: 'system', subtype: 'compact_boundary', uuid: 'b2', parentUuid: null },
    local('c3', 'b2', '<command-name>/compact</command-name>')
  ]
  await writeFile(
    join(root, 'projects', BUCKET, `${SOURCE}.jsonl`),
    `${rows.map((value) => JSON.stringify(value)).join('\n')}\n`
  )
  const parentOf = (promptUuid: string) =>
    readClaudePromptParentUuid({
      providerSessionId: SOURCE,
      promptUuid,
      claudeConfigDir: root
    })

  expect(await parentOf('c1')).toBe('a1')
  expect(await parentOf('u2')).toBe('o1')
  expect(await parentOf('c2')).toBe('a2')
  expect(await parentOf('c3')).toBeUndefined()
})
