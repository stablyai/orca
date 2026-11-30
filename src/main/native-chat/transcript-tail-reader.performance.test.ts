import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { readNativeChatTranscriptTailFile } from './transcript-tail-reader'

it('stops decoding at the Find page byte limit at N and 10N depth', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-find-pages-'))
  const path = join(directory, 'chat.jsonl')
  const block = { type: 'text' as const, text: 'x'.repeat(512) }
  try {
    for (const size of [250, 2500]) {
      const source = Array.from({ length: size }, (_, id) => JSON.stringify({ id })).join('\n')
      await writeFile(path, `${source}\n`)
      const decode = vi.fn((line: string) => ({
        id: String(JSON.parse(line).id),
        role: 'assistant' as const,
        blocks: [block],
        timestamp: null,
        source: 'transcript' as const
      }))
      const found: string[] = []
      let pages = 0
      let before: number | undefined
      for (;;) {
        const page = await readNativeChatTranscriptTailFile(
          path,
          400,
          decode,
          true,
          before,
          undefined,
          undefined,
          undefined,
          true,
          undefined,
          8192
        )
        pages++
        expect(page.messages.length).toBeLessThan(16)
        expect(page.beforeOffset).toBeLessThan(before ?? Infinity)
        found.push(...page.messages.toReversed().map((row) => row.id))
        if (!page.hasMore) {
          break
        }
        before = page.beforeOffset
      }
      expect(found).toEqual(Array.from({ length: size }, (_, index) => String(size - index - 1)))
      expect(decode.mock.calls.length).toBe(size + pages - 1)
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
