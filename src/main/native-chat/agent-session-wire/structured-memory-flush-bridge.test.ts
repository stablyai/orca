import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { z } from 'zod'
import { StructuredMemoryFlushBridge } from './structured-memory-flush-bridge'

test('a preservation lease cannot persist after cancellation, completion, or source revocation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-flush-bridge-'))
  const file = join(directory, 'saved')
  let authorized = true
  const bridge = await StructuredMemoryFlushBridge.open(
    async (signal) => ({
      prompt: 'Preserve the authorized source.',
      revalidate: async () => {
        signal.throwIfAborted()
      },
      tools: [
        {
          name: 'remember',
          description: 'Preserve one fact.',
          schema: { text: z.string() },
          invoke: async (value) => {
            signal.throwIfAborted()
            const { text } = z.strictObject({ text: z.string() }).parse(value)
            await writeFile(file, text)
            return { saved: true }
          }
        }
      ]
    }),
    () => {
      if (!authorized) {
        throw new Error('Source revoked')
      }
    }
  )
  const config = z
    .object({ endpoint: z.string().url(), token: z.string() })
    .parse(JSON.parse(bridge.configuration))
  const call = (body: unknown, token = config.token) =>
    fetch(config.endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
  const begin = async () => {
    const response = await call({ operation: 'begin' })
    expect(response.status).toBe(200)
    return z.object({ runId: z.uuid() }).parse(await response.json()).runId
  }
  try {
    expect((await call({ operation: 'begin' }, 'forged')).status).toBe(403)
    const first = await begin()
    bridge.cancel()
    expect(
      (
        await call({
          operation: 'tool',
          runId: first,
          name: 'remember',
          input: { text: 'cancelled' }
        })
      ).status
    ).toBe(409)
    const second = await begin()
    expect(second).not.toBe(first)
    expect(
      (
        await call({
          operation: 'tool',
          runId: first,
          name: 'remember',
          input: { text: 'stale lease' }
        })
      ).status
    ).toBe(409)
    expect(
      (
        await call({
          operation: 'tool',
          runId: second,
          name: 'remember',
          input: { text: 'retained' }
        })
      ).status
    ).toBe(200)
    expect((await call({ operation: 'finish', runId: second })).status).toBe(200)
    expect(
      (
        await call({
          operation: 'tool',
          runId: second,
          name: 'remember',
          input: { text: 'replayed' }
        })
      ).status
    ).toBe(409)
    const third = await begin()
    authorized = false
    expect(
      (
        await call({
          operation: 'tool',
          runId: third,
          name: 'remember',
          input: { text: 'revoked' }
        })
      ).status
    ).toBe(409)
    expect(await readFile(file, 'utf8')).toBe('retained')
  } finally {
    await bridge.close()
    await bridge.close()
    await rm(directory, { recursive: true, force: true })
  }
})
