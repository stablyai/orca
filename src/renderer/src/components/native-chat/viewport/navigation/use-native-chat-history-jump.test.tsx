// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import {
  NATIVE_CHAT_HISTORY_JUMP_MAX_PAGES,
  useNativeChatHistoryJump,
  type HistoryJumpResult
} from './use-native-chat-history-jump'
import { NATIVE_CHAT_RESTORE_MAX_PAGES } from './use-native-chat-reading-position'

it('a returning chat reads at most its restore budget of older pages across every try, then gives up on the bookmark', async () => {
  let pagesRead = 0
  const jump = renderHook(() =>
    useNativeChatHistoryJump({
      step: () => 'page',
      sessionKey: 'session',
      isVisible: true,
      loadEarlier: async () => {
        pagesRead += 1
        return 'applied'
      }
    })
  )
  const budget = { pages: NATIVE_CHAT_RESTORE_MAX_PAGES }
  const tryOnce = async (): Promise<HistoryJumpResult | null> => {
    let result: HistoryJumpResult | null = null
    act(() =>
      jump.result.current.start(
        { kind: 'item', id: 'deep', offset: 0, budget },
        (settled) => (result = settled)
      )
    )
    // Each page waits for a commit, so the jump advances one act at a time.
    for (let tick = 0; tick < 50 && result === null; tick++) {
      await act(async () => {
        await Promise.resolve()
      })
    }
    return result
  }
  expect(await tryOnce()).toBe('budget-exhausted')
  // A retry of the same return, as after a reconnect, has nothing left to read.
  expect(await tryOnce()).toBe('budget-exhausted')
  expect(pagesRead).toBe(3)
})

it("a superseded page doesn't spend a return's restore budget", async () => {
  let loads = 0
  const jump = renderHook(() =>
    useNativeChatHistoryJump({
      step: () => 'page',
      sessionKey: 'session',
      isVisible: true,
      // A reconnect supersedes the first read; the rest apply.
      loadEarlier: async () => (++loads === 1 ? 'superseded' : 'applied')
    })
  )
  const budget = { pages: NATIVE_CHAT_RESTORE_MAX_PAGES }
  const results: HistoryJumpResult[] = []
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = results.length
    act(() =>
      jump.result.current.start({ kind: 'item', id: 'deep', offset: 0, budget }, (settled) =>
        results.push(settled)
      )
    )
    for (let tick = 0; tick < 50 && results.length === before; tick++) {
      await act(async () => {
        await Promise.resolve()
      })
    }
  }
  expect(results).toEqual(['superseded', 'budget-exhausted'])
  expect(loads - 1).toBe(NATIVE_CHAT_RESTORE_MAX_PAGES)
})

it.each([
  { kind: 'subagent', agentId: 'child' },
  { kind: 'item', id: 'linked' }
] as const)('resumes a superseded $kind jump with the newly activated reader', async (target) => {
  let active = false
  let loaded = false
  const jump = renderHook(() =>
    useNativeChatHistoryJump({
      step: () => (loaded ? 'landed' : 'page'),
      sessionKey: 'reused',
      isVisible: true,
      loadEarlier: async () => {
        if (!active) {
          return 'superseded'
        }
        loaded = true
        return 'applied'
      }
    })
  )
  const results: HistoryJumpResult[] = []
  await act(async () => {
    jump.result.current.start(target, (result) => results.push(result))
    active = true
  })
  expect(results).toEqual(['landed'])
})

it('keeps a newer link pending across stale commits until the reader catches up', async () => {
  const jump = renderHook(
    (readCurrent: boolean) =>
      useNativeChatHistoryJump({
        step: () => (readCurrent ? 'landed' : 'page'),
        sessionKey: 'warm',
        isVisible: true,
        readCurrent,
        loadEarlier: async () => 'exhausted'
      }),
    { initialProps: false }
  )
  const results: HistoryJumpResult[] = []
  await act(async () => {
    jump.result.current.start({ kind: 'item', id: 'newer' }, (result) => results.push(result))
  })
  await act(async () => jump.rerender(false))
  expect(results).toEqual([])
  await act(async () => jump.rerender(true))
  expect(results).toEqual(['landed'])
})

it('allows the full page bound for an unbounded deep jump', async () => {
  let loads = 0
  const jump = renderHook(() =>
    useNativeChatHistoryJump({
      step: () => 'page',
      sessionKey: 'deep',
      isVisible: true,
      loadEarlier: async () => {
        loads += 1
        return 'applied'
      }
    })
  )
  let result: HistoryJumpResult | null = null
  act(() =>
    jump.result.current.start({ kind: 'item', id: 'deep' }, (settled) => (result = settled))
  )
  for (let tick = 0; tick < NATIVE_CHAT_HISTORY_JUMP_MAX_PAGES + 20 && result === null; tick++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
  expect(result).toBe('budget-exhausted')
  expect(loads).toBe(NATIVE_CHAT_HISTORY_JUMP_MAX_PAGES)
})

it('does not charge a superseded page against the deep-jump bound', async () => {
  let loads = 0
  const jump = renderHook(() =>
    useNativeChatHistoryJump({
      step: () => 'page',
      sessionKey: 'deep-superseded',
      isVisible: true,
      loadEarlier: async () => {
        loads += 1
        return loads === 1 ? 'superseded' : 'applied'
      }
    })
  )
  let result: HistoryJumpResult | null = null
  act(() =>
    jump.result.current.start({ kind: 'item', id: 'deep' }, (settled) => (result = settled))
  )
  for (let tick = 0; tick < NATIVE_CHAT_HISTORY_JUMP_MAX_PAGES + 30 && result === null; tick++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
  expect(result).toBe('budget-exhausted')
  expect(loads).toBe(NATIVE_CHAT_HISTORY_JUMP_MAX_PAGES + 1)
})
