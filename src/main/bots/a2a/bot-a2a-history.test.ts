import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { BotA2aStore } from './bot-a2a-store'

it('bounds persisted portable inputs without breaking receipt replay or legacy detection', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'a2a-history-'))
  try {
    const store = await BotA2aStore.open(directory)
    const publication = await store.publish('bot', 'https://fixture.invalid', 'Reply')
    const client = await store.createClient('bot', 'Alice')
    const context = {
      id: 'context',
      publicationId: publication.id,
      clientId: client.id,
      sessionId: 'session'
    }
    const receipt = (key: string) => ({
      key,
      publicationId: publication.id,
      clientId: client.id,
      contextId: context.id,
      replyId: key,
      fingerprint: 'retained-hash'
    })
    await store.admit(context, receipt('old'))
    await store.settle('old', { input: 'a'.repeat(32_000), reply: 'b'.repeat(64_000) })
    await store.admit(context, receipt('new'))
    await store.settle('new', { input: 'c'.repeat(32_000), reply: 'd'.repeat(64_000) })
    await store.admit(context, { ...receipt('failed'), input: 'failed-sensitive-input' })
    await store.settle('failed', { error: 'Failed' })
    const reloaded = await BotA2aStore.open(directory)
    expect(reloaded.receipt('old')).toMatchObject({
      fingerprint: 'retained-hash',
      reply: 'b'.repeat(64_000),
      inputPruned: true
    })
    expect(reloaded.receipt('old')?.input).toBeUndefined()
    expect(reloaded.receipt('failed')?.input).toBeUndefined()
    expect(await readFile(join(directory, 'bot-a2a.json'), 'utf8')).not.toContain(
      'failed-sensitive-input'
    )
    expect(reloaded.conversation(context)).toEqual([
      { user: 'c'.repeat(32_000), assistant: 'd'.repeat(64_000) }
    ])
    await reloaded.settle('old', { error: 'Access revoked during settlement' })
    expect(reloaded.receipt('old')?.reply).toBeUndefined()
    expect(reloaded.receipt('old')?.error).toBe('Access revoked during settlement')
    const legacy = { ...context, id: 'legacy' }
    await reloaded.admit(legacy, { ...receipt('legacy'), contextId: legacy.id })
    await reloaded.settle('legacy', { reply: 'Legacy reply' })
    expect(() => reloaded.conversation(legacy)).toThrow('predates portable conversation history')
    expect(reloaded.receipt('legacy')?.reply).toBe('Legacy reply')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
