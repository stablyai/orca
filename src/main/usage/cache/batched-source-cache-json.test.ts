import { expect, it } from 'vitest'
import { parseBatchedSourceCacheJson } from './batched-source-cache-json'

it('keeps complete ownership records exactly once when a nested path interrupts batching', async () => {
  const ref = { schemaVersion: 7, worktreeFingerprint: null }
  const first = 'a'.repeat(48_000)
  const middle = 'k'.repeat(20_000)
  const last = 'b'.repeat(120_000)
  async function* document(footer: string) {
    yield `{"schemaVersion":7,"worktreeFingerprint":null,"sources":[{"path":"a","ownedEventKeys":["${first}"]},`
    yield `{"path":"b","ownedEventKeys":["${middle}"],`
    yield '"extra":[{},{"path":"nested","text":"'
    yield last
    yield `"}]}${footer}`
  }
  expect(await parseBatchedSourceCacheJson(document(']}'), ref)).toStrictEqual({
    schemaVersion: 7,
    worktreeFingerprint: null,
    sources: [
      { path: 'a', ownedEventKeys: [first] },
      { path: 'b', ownedEventKeys: [middle], extra: [{}, { path: 'nested', text: last }] }
    ]
  })
  await expect(parseBatchedSourceCacheJson(document(']'), ref)).rejects.toThrow()
})
