// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { NativeChatOlderPageResult } from '../history/native-chat-pagination'
import {
  useNativeChatHistoryJump,
  type HistoryJumpResult,
  type NativeChatHistoryJumpBudget,
  type NativeChatHistoryJumpStep
} from './use-native-chat-history-jump'

function countedBudget(pages: number): NativeChatHistoryJumpBudget & { charged: () => number } {
  let charged = 0
  return {
    charge: () => (charged < pages ? (charged += 1) > 0 : false),
    refund: () => {
      charged -= 1
    },
    charged: () => charged
  }
}

async function settle(): Promise<void> {
  for (let tick = 0; tick < 20; tick++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

type Props = {
  step: NativeChatHistoryJumpStep
  loadEarlier: () => Promise<NativeChatOlderPageResult>
  identity: string
  hold: () => void
}

function renderJump(initial: Props) {
  return renderHook(
    (props: Props) =>
      useNativeChatHistoryJump({
        step: props.step,
        loadEarlier: props.loadEarlier,
        identity: props.identity,
        beforeBudgetedPage: props.hold,
        sessionKey: 'session',
        isVisible: true
      }),
    { initialProps: initial }
  )
}

it('a restore out of pages is deferred, not missing; only failed or superseded pages are refunded', async () => {
  const results: NativeChatOlderPageResult[] = ['failed', 'superseded', 'applied', 'unchanged']
  const budget = countedBudget(3)
  const outcomes: HistoryJumpResult[] = []
  const jump = renderJump({
    step: () => 'page',
    loadEarlier: async () => results.shift() ?? 'applied',
    identity: 'tab:a',
    hold: () => {}
  })
  for (let attempt = 0; attempt < 4; attempt++) {
    act(() =>
      jump.result.current.start(
        { kind: 'item', id: 'deep', offset: 0, budget, identity: 'tab:a' },
        (result) => outcomes.push(result)
      )
    )
    await settle()
  }
  // failed and superseded gave their pages back; applied was charged and unchanged ended the run, charged.
  expect(outcomes).toEqual(['failed', 'superseded', 'deferred', 'deferred'])
  expect(budget.charged()).toBe(3)
})

it('a restore resumed after another chat is committed reads, holds and steps nothing there', async () => {
  let resolveA: (result: NativeChatOlderPageResult) => void = () => {}
  const stepA = vi.fn<NativeChatHistoryJumpStep>(() => 'page')
  const stepB = vi.fn<NativeChatHistoryJumpStep>(() => 'page')
  const loadB = vi.fn(async (): Promise<NativeChatOlderPageResult> => 'applied')
  const holdB = vi.fn()
  const budget = countedBudget(3)
  const refund = vi.spyOn(budget, 'refund')
  let outcome: HistoryJumpResult | null = null
  const jump = renderJump({
    step: stepA,
    loadEarlier: () =>
      new Promise((resolve) => {
        resolveA = resolve
      }),
    identity: 'tab-a:t',
    hold: () => {}
  })
  act(() =>
    jump.result.current.start(
      { kind: 'item', id: 'deep', offset: 0, budget, identity: 'tab-a:t' },
      (result) => (outcome = result)
    )
  )
  await settle()
  expect(budget.charged()).toBe(1)
  // Same session, so nothing aborts the run: only the committed identity can stop it.
  jump.rerender({ step: stepB, loadEarlier: loadB, identity: 'tab-b:t', hold: holdB })
  await act(async () => resolveA('failed'))
  await settle()
  expect(outcome).toBe('aborted')
  expect(refund).toHaveBeenCalledTimes(1)
  expect(stepB).not.toHaveBeenCalled()
  expect(loadB).not.toHaveBeenCalled()
  expect(holdB).not.toHaveBeenCalled()
})

it('a restore whose page lands after another chat committed stops, keeping the charge', async () => {
  const stepB = vi.fn<NativeChatHistoryJumpStep>(() => 'page')
  const loadB = vi.fn(async (): Promise<NativeChatOlderPageResult> => 'applied')
  const budget = countedBudget(3)
  let outcome: HistoryJumpResult | null = null
  const jump = renderJump({
    step: () => 'page',
    loadEarlier: async () => 'applied',
    identity: 'tab-a:t',
    hold: () => {}
  })
  // B commits in the same act as the start, before A's page settles.
  act(() => {
    jump.result.current.start(
      { kind: 'item', id: 'deep', offset: 0, budget, identity: 'tab-a:t' },
      (result) => (outcome = result)
    )
    jump.rerender({ step: stepB, loadEarlier: loadB, identity: 'tab-b:t', hold: () => {} })
  })
  await settle()
  expect(outcome).toBe('aborted')
  expect(stepB).not.toHaveBeenCalled()
  expect(loadB).not.toHaveBeenCalled()
  // The applied page stays charged.
  expect(budget.charged()).toBe(1)
})

it('a rail pick keeps paging through a transcript switch, as before', async () => {
  let pages = 0
  const stepB = vi.fn<NativeChatHistoryJumpStep>(() => (pages >= 2 ? 'landed' : 'page'))
  let outcome: HistoryJumpResult | null = null
  const jump = renderJump({
    step: () => 'page',
    loadEarlier: async () => {
      pages += 1
      return 'applied'
    },
    identity: 'tab-a:t',
    hold: () => {}
  })
  act(() => jump.result.current.start({ kind: 'rail', id: 'pick' }, (result) => (outcome = result)))
  jump.rerender({
    step: stepB,
    loadEarlier: async () => {
      pages += 1
      return 'applied'
    },
    identity: 'tab-a:u',
    hold: () => {}
  })
  await settle()
  expect(outcome).toBe('landed')
  expect(stepB).toHaveBeenCalled()
})
