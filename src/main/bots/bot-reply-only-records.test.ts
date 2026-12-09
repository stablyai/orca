import { expect, it } from 'vitest'
import { mkdtemp, rm, mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BotLookAroundStore, lookAroundFileIo } from './bot-look-around-store'
import { withBackgroundRun } from './bot-background-run-history'
import { assertLookAroundMayCall } from '../runtime/rpc/look-around-rpc-guard'

it('keeps reply-only authority after trimming, deleting the bot and reopening disk state, and refuses failed persistence', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'orca-summary-role-'))
  const file = join(folder, 'roles.json')
  try {
    const open = () =>
      new BotLookAroundStore(
        lookAroundFileIo(() => file),
        () => {}
      )
    const store = open()
    const add = (id: string) =>
      store.update('bot', (state) => ({
        state: {
          ...state,
          homeSummary: withBackgroundRun(state.homeSummary ?? { runs: [] }, id, 1, 1)
        },
        result: undefined
      }))
    await mkdir(file)
    add('first')
    await expect(store.requireFlushed()).rejects.toBeDefined()
    await rm(file, { recursive: true })
    add('second')
    await store.requireFlushed()
    store.update('unused', (state) => ({ state: { ...state, seenAt: 1 }, result: undefined }))
    store.forget('unused')
    store.forget('bot')
    await store.requireFlushed()
    expect(JSON.parse(await readFile(file, 'utf8')).bots.unused).toBeUndefined()
    const restored = open()
    expect(restored.botOfReplyOnly('first')).toBe('bot')
    expect(restored.botOfReplyOnly('second')).toBe('bot')
    expect(restored.get('bot').homeSummary?.runs).toEqual([])
    expect(() =>
      assertLookAroundMayCall(
        { lookAround: restored },
        {
          method: 'orchestration.dispatch',
          orchestrationCompatibilityEvidence: { agentSessionId: 'first' }
        },
        undefined
      )
    ).toThrow('only replies')
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
