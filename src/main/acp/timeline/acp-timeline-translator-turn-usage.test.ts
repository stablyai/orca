import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import type { CodebuddyTurnUsage } from '../acp-dialects/codebuddy-turn-usage'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const USAGE: CodebuddyTurnUsage = {
  credit: 1,
  promptTokens: 10,
  completionTokens: 2,
  totalTokens: 12
}

const translators: AcpTimelineTranslator[] = []

afterEach(() => {
  for (const translator of translators.splice(0)) {
    translator.dispose()
  }
  vi.useRealTimers()
})

function translatorWith(read: NonNullable<AcpDialect['turnUsage']>): AcpTimelineTranslator {
  const translator = new AcpTimelineTranslator({
    sessionId: '11111111-2222-3333-4444-555555555555',
    dialect: { ...GENERIC_ACP_DIALECT, turnUsage: read }
  })
  translators.push(translator)
  return translator
}

describe('AcpTimelineTranslator turn usage reads', () => {
  it('keeps one usage read in flight per translator', async () => {
    const first = Promise.withResolvers<CodebuddyTurnUsage | undefined>()
    const calls: { since: number; signal: AbortSignal }[] = []
    const translator = translatorWith((_id, _env, options) => {
      calls.push({ since: options!.since, signal: options!.signal! })
      return calls.length === 1 ? first.promise : Promise.resolve(undefined)
    })

    const pending = translator.turnUsage.read(1_000)
    await expect(translator.turnUsage.read(2_000)).resolves.toBeUndefined()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.since).toBe(1_000)

    first.resolve(USAGE)
    await expect(pending).resolves.toEqual(USAGE)
    await expect(translator.turnUsage.read(3_000)).resolves.toBeUndefined()
    expect(calls).toHaveLength(2)
    expect(calls[1]?.since).toBe(3_000)
  })

  it('aborts a stalled read at the timeout and starts no new read while it remains pending', async () => {
    vi.useFakeTimers()
    const stalled = Promise.withResolvers<CodebuddyTurnUsage | undefined>()
    const signals: AbortSignal[] = []
    const translator = translatorWith((_id, _env, options) => {
      signals.push(options!.signal!)
      return stalled.promise
    })

    const timedOut = translator.turnUsage.read(1_000)
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(timedOut).resolves.toBeUndefined()
    expect(signals).toHaveLength(1)
    expect(signals[0]?.aborted).toBe(true)

    await expect(translator.turnUsage.read(2_000)).resolves.toBeUndefined()
    expect(signals).toHaveLength(1)

    stalled.resolve(undefined)
    await Promise.resolve()
    await Promise.resolve()
    await expect(translator.turnUsage.read(3_000)).resolves.toBeUndefined()
    expect(signals).toHaveLength(2)
  })

  it('shares one in-flight read across translators for the same session', async () => {
    const stalled = Promise.withResolvers<CodebuddyTurnUsage | undefined>()
    let calls = 0
    const read: NonNullable<AcpDialect['turnUsage']> = () => {
      calls += 1
      return calls === 1 ? stalled.promise : Promise.resolve(USAGE)
    }
    const first = translatorWith(read)
    const second = translatorWith(read)

    const pending = first.turnUsage.read(1_000)
    await expect(second.turnUsage.read(1_000)).resolves.toBeUndefined()
    expect(calls).toBe(1)

    stalled.resolve(USAGE)
    await expect(pending).resolves.toEqual(USAGE)
    await Promise.resolve()
    await Promise.resolve()
    await expect(second.turnUsage.read(1_000)).resolves.toEqual(USAGE)
    expect(calls).toBe(2)
  })

  it('aborts a pending read on dispose', async () => {
    const stalled = Promise.withResolvers<CodebuddyTurnUsage | undefined>()
    let signal: AbortSignal | undefined
    const translator = translatorWith((_id, _env, options) => {
      signal = options!.signal
      return stalled.promise
    })

    const pending = translator.turnUsage.read(1_000)
    expect(signal?.aborted).toBe(false)
    translator.dispose()
    expect(signal?.aborted).toBe(true)
    await expect(pending).resolves.toBeUndefined()
    stalled.resolve(USAGE)
  })
})
