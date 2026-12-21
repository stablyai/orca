// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { FallbackAgentId } from '../../../../../shared/settings/shared-fallback-agents'
import { removeFallbackAgent } from './fallback-agent-list-edit'
import { usePendingSettingValue } from './use-pending-setting-value'

it('builds a second quick edit on the first, not on the stored list', async () => {
  type List = FallbackAgentId[]
  const writes: { value: List; settle: () => void }[] = []
  const write = (value: List) =>
    new Promise<void>((settle) => {
      writes.push({ value, settle })
    })
  let stored: List = ['codex', 'gemini', 'grok']
  const { result, rerender } = renderHook(() => usePendingSettingValue(stored, write))

  act(() => result.current[1](removeFallbackAgent(result.current[0], 'codex')))
  act(() => result.current[1](removeFallbackAgent(result.current[0], 'gemini')))
  expect(writes.map((entry) => entry.value)).toEqual([['gemini', 'grok'], ['grok']])

  stored = ['gemini', 'grok']
  await act(async () => writes[0]!.settle())
  expect(result.current[0]).toEqual(['grok'])

  stored = ['grok']
  await act(async () => writes[1]!.settle())
  rerender()
  expect(result.current[0]).toEqual(['grok'])
})
