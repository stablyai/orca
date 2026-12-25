// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import type {
  SessionOptionDescriptor,
  SessionOptionSetResult,
  SessionOptionsSurface
} from '#shared/native-chat/input/native-chat-session-options'
import { useNativeChatPlanMode } from './NativeChatComposerPlanChip'

it('serializes next-turn mode changes in the same frame until the pending write settles', async () => {
  const snapshot: SessionOptionDescriptor[] = [
    {
      id: 'interactionMode',
      label: 'Mode',
      kind: {
        type: 'select',
        currentValue: 'default',
        choices: [
          { value: 'default', label: 'Build' },
          { value: 'plan', label: 'Plan' }
        ]
      },
      valueSource: 'reported',
      transport: 'agent-session',
      settable: true
    }
  ]
  const first = Promise.withResolvers<SessionOptionSetResult>()
  const writes: string[] = []
  const surface: SessionOptionsSurface = {
    getSnapshot: () => snapshot,
    setOption: async (_id, value) => {
      writes.push(String(value))
      return first.promise
    },
    invokeAction: async () => ({ snapshot }),
    subscribe: () => () => {}
  }
  const { result, unmount } = renderHook(() => useNativeChatPlanMode({ surface, snapshot }))
  expect(result.current?.canToggle).toBe(true)
  act(() => {
    result.current?.toggle()
    result.current?.toggle()
  })
  expect(writes).toEqual(['plan'])
  expect(result.current?.disabled).toBe(true)
  await act(async () => first.resolve({ snapshot }))
  expect(result.current?.disabled).toBe(false)
  await act(async () => result.current?.toggle())
  expect(writes).toEqual(['plan', 'plan'])
  unmount()
})
