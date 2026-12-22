import { expect, it } from 'vitest'
import { chat, turn } from './codex-thread-catch-up-contract-test-fixture'

it('restores the end of a long Codex page after a journal epoch change', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  await c.open([turn(0)])
  await c.replaceEpoch('legacy_import', [])

  const heavy = (index: number) => ({
    ...turn(index),
    items: Array.from({ length: 520 }, (_, i) => ({
      type: 'reasoning',
      id: `r-${index}-${i}`,
      summary: ['Thinking'],
      content: [],
      status: 'completed'
    }))
  })
  await c.open([heavy(1), heavy(2), turn(3)])
  expect((await c.texts()).at(-1)).toBe('assistant:answer 3')
})
