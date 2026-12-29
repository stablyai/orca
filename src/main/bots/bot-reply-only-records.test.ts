import { expect, it } from 'vitest'
import { mkdtemp, rm, mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BotLookAroundStore, lookAroundFileIo } from './look-around/bot-look-around-store'
import { withBackgroundRun } from './automations/bot-background-run-history'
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
        { parts: { bots: { lookAround: restored } } },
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

it('preserves role authority and other bots across cached writes, trimming and deletion', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'orca-summary-index-'))
  const file = join(folder, 'roles.json')
  const open = () =>
    new BotLookAroundStore(
      lookAroundFileIo(() => file),
      () => {}
    )
  try {
    const store = open()
    const add = (botId: string, id: string) =>
      store.update(botId, (state) => ({
        state: {
          ...state,
          homeSummary: withBackgroundRun(state.homeSummary ?? { runs: [] }, id, 1, 1)
        },
        result: undefined
      }))
    add('other', 'other-summary')
    add('bot', 'first')
    expect(store.botOfReplyOnly('first')).toBe('bot')
    await store.requireFlushed()
    add('bot', 'second')
    expect(store.botOfReplyOnly('first')).toBe('bot')
    expect(store.botOfHomeSummary('second')).toBe('bot')
    store.update('bot', (state) => ({
      state: {
        ...state,
        homeSummary: {
          ...state.homeSummary!,
          runs: [{ sessionId: 'second', startedAt: 1, endedAt: 2 }]
        }
      },
      result: undefined
    }))
    await store.requireFlushed()
    store.forget('bot')
    expect(store.botOfReplyOnly('first')).toBe('bot')
    expect(store.botOfReplyOnly('second')).toBe('bot')
    store.update('unused', (state) => ({ state: { ...state, seenAt: 1 }, result: undefined }))
    await store.requireFlushed()
    store.forget('unused')
    await store.requireFlushed()
    const restored = open()
    expect(restored.botOfReplyOnly('first')).toBe('bot')
    expect(restored.botOfHomeSummary('second')).toBe('bot')
    expect(restored.botOfReplyOnly('other-summary')).toBe('other')
    expect(JSON.parse(await readFile(file, 'utf8')).bots.unused).toBeUndefined()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
