// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import type {
  SessionOptionDescriptor,
  SessionOptionSetResult,
  SessionOptionsSurface
} from '#shared/native-chat/input/native-chat-session-options'
import { useNativeChatPlanMode } from './NativeChatComposerPlanChip'

it.each(['default', 'plan'] as const)(
  'serializes next-turn mode changes from %s until the pending write settles',
  async (currentMode) => {
    const nextMode = currentMode === 'default' ? 'plan' : 'default'
    const snapshot: SessionOptionDescriptor[] = [
      {
        id: 'interactionMode',
        label: 'Mode',
        kind: {
          type: 'select',
          currentValue: currentMode,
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
    const { result, rerender, unmount } = renderHook(
      ({ snapshot }) => useNativeChatPlanMode({ surface, snapshot }),
      { initialProps: { snapshot } }
    )
    expect(result.current?.canToggle).toBe(true)
    act(() => {
      result.current?.toggle()
      result.current?.toggle()
    })
    expect(writes).toEqual([nextMode])
    expect(result.current?.disabled).toBe(true)
    await act(async () => first.resolve({ snapshot }))
    expect(result.current?.disabled).toBe(false)
    await act(async () => result.current?.toggle())
    expect(writes).toEqual([nextMode, nextMode])
    const updatedSnapshot: SessionOptionDescriptor[] = snapshot.map((entry) =>
      entry.kind.type === 'select'
        ? { ...entry, kind: { ...entry.kind, currentValue: nextMode } }
        : entry
    )
    rerender({ snapshot: updatedSnapshot })
    await act(async () => result.current?.toggle())
    expect(writes).toEqual([nextMode, nextMode, currentMode])
    unmount()
  }
)
