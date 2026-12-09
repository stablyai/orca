import { expect, it } from 'vitest'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBotMemoryRecord } from './bot-memory-record'
import { localBotHomeFilesystem } from './bot-home'
import { homeSummaryText, saveHomeSummary } from './bot-home-summary'

it('publishes validated snapshots without overwriting edits or changing the memory index for stale context', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'orca-summary-memory-'))
  const source = {
    sessionId: 'home',
    cursor: { epoch: 'epoch', sequence: 10 },
    capturedAt: 0,
    truncated: true,
    messages: []
  }
  const reply = JSON.stringify({
    overview: 'The release is waiting for review.',
    openWork: ['Review PR 42.'],
    decisions: [],
    risks: [],
    nextSteps: ['Read the reviewer’s response.']
  })
  const first = '11111111-1111-4111-8111-111111111111'
  const second = '22222222-2222-4222-8222-222222222222'
  try {
    const memory = createBotMemoryRecord(localBotHomeFilesystem)
    const text = homeSummaryText(reply, source)
    const save = (id: string, current = true) =>
      saveHomeSummary(memory, localBotHomeFilesystem, 'bot', folder, id, text, async () => current)
    await writeFile(
      join(folder, 'MEMORY.md'),
      '# Memory\n- Preserve the release checklist.\n- Home context snapshot: Keep this owner note.\n'
    )
    await save(first)
    const before = await readFile(join(folder, 'MEMORY.md'), 'utf8')
    expect(before).toContain(`memory/home-context-${first}.md`)
    expect(before).toContain('Preserve the release checklist.')
    expect(before).toContain('- Home context snapshot: Keep this owner note.')
    expect(text).toContain('partial recent excerpt')
    await save(first)
    expect(await readFile(join(folder, 'MEMORY.md'), 'utf8')).toBe(before)
    await expect(save(second, false)).rejects.toThrow('changed')
    expect(await readFile(join(folder, 'MEMORY.md'), 'utf8')).toBe(before)
    const topic = join(folder, 'memory', `home-context-${first}.md`)
    await writeFile(topic, 'Owner edit')
    await expect(save(first)).rejects.toThrow('edited')
    expect(await readFile(topic, 'utf8')).toBe('Owner edit')
    await save(second)
    const latest = await readFile(join(folder, 'MEMORY.md'), 'utf8')
    expect(latest).toContain('- Home context snapshot: Keep this owner note.')
    expect(latest).toContain(`memory/home-context-${second}.md`)
    expect(latest).not.toContain(`memory/home-context-${first}.md`)

    expect(() => homeSummaryText('{"overview":"fabricated"}', source)).toThrow()
    expect(() => homeSummaryText('x'.repeat(6001), source)).toThrow('limit')
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
