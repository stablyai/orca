// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { FallbackAgentEntry } from '../../../../../shared/settings/fallback-agent-entries'
import { removeFallbackEntry } from './fallback-agent-list-edit'
import { usePendingSettingValue } from './use-pending-setting-value'

it('builds a second quick edit on the first, not on the stored list', async () => {
  type List = FallbackAgentEntry[]
  const list = (...agents: FallbackAgentEntry['agent'][]): List =>
    agents.map((agent) => ({ agent }))
  const writes: { value: List; settle: () => void }[] = []
  const write = (value: List) =>
    new Promise<void>((settle) => {
      writes.push({ value, settle })
    })
  let stored: List = list('codex', 'gemini', 'grok')
  const { result, rerender } = renderHook(() => usePendingSettingValue(stored, write, 'local'))

  act(() => result.current[1](removeFallbackEntry(result.current[0], 0)))
  act(() => result.current[1](removeFallbackEntry(result.current[0], 0)))
  expect(writes.map((entry) => entry.value)).toEqual([list('gemini', 'grok'), list('grok')])

  stored = list('gemini', 'grok')
  await act(async () => writes[0]!.settle())
  expect(result.current[0]).toEqual(list('grok'))

  stored = list('grok')
  await act(async () => writes[1]!.settle())
  rerender()
  expect(result.current[0]).toEqual(list('grok'))
})

it('keeps each host’s pending edit to that host', () => {
  const writes: (() => void)[] = []
  const write = () => new Promise<void>((settle) => void writes.push(settle))
  let host = 'host-a'
  const stored = new Map([
    ['host-a', ['codex']],
    ['host-b', ['gemini']]
  ])
  const { result, rerender } = renderHook(() =>
    usePendingSettingValue(stored.get(host) ?? [], write, host)
  )
  act(() => result.current[1]([]))
  expect(result.current[0]).toEqual([])
  host = 'host-b'
  rerender()
  expect(result.current[0]).toEqual(['gemini'])
  act(() => result.current[1](['grok']))
  // Back on the first host, its own edit still shows until its write settles.
  host = 'host-a'
  rerender()
  expect(result.current[0]).toEqual([])
})
