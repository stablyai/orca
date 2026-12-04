// @vitest-environment happy-dom

import { renderHook, act } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { useDeferredLiveEffort } from './use-deferred-live-effort'

const select = (id: string, current: string, values: string[]): SessionOptionDescriptor => ({
  id,
  label: id,
  transport: 'agent-session',
  settable: true,
  valueSource: 'reported',
  kind: {
    type: 'select',
    currentValue: current,
    choices: values.map((value) => ({ value, label: value }))
  }
})

const NONE = new Set<string>()
const NO_OPTIONS: SessionOptionDescriptor[] = []
const PENDING = new Set(['model'])

it("sets a level picked with a new model once that model's levels arrive", () => {
  const set = vi.fn()
  const haiku = select('model', 'haiku', ['haiku', 'sonnet'])
  const view = renderHook(
    ({ model, options, pending }) => useDeferredLiveEffort(model, options, pending, set),
    { initialProps: { model: haiku, options: NO_OPTIONS, pending: NONE } }
  )
  act(() => view.result.current('sonnet', 'low'))
  view.rerender({ model: haiku, options: NO_OPTIONS, pending: PENDING })
  expect(set).not.toHaveBeenCalled()
  const effort = select('effort', 'high', ['low', 'high'])
  view.rerender({
    model: select('model', 'sonnet', ['haiku', 'sonnet']),
    options: [effort],
    pending: NONE
  })
  expect(set).toHaveBeenCalledWith(effort, 'low')
})

it('drops the level when the model write settles on another model', () => {
  const set = vi.fn()
  const haiku = select('model', 'haiku', ['haiku', 'sonnet'])
  const effort = select('effort', 'high', ['low', 'high'])
  const view = renderHook(
    ({ model, pending }) => useDeferredLiveEffort(model, [effort], pending, set),
    { initialProps: { model: haiku, pending: NONE } }
  )
  act(() => view.result.current('sonnet', 'low'))
  view.rerender({ model: haiku, pending: PENDING })
  view.rerender({ model: haiku, pending: NONE })
  view.rerender({ model: select('model', 'sonnet', ['haiku', 'sonnet']), pending: NONE })
  expect(set).not.toHaveBeenCalled()
})

it('waits out an optimistic model shown while its write is pending', () => {
  const set = vi.fn()
  const view = renderHook(
    ({ model, options, pending }) => useDeferredLiveEffort(model, options, pending, set),
    {
      initialProps: {
        model: select('model', 'haiku', ['haiku', 'sonnet']),
        options: NO_OPTIONS,
        pending: NONE
      }
    }
  )
  act(() => view.result.current('sonnet', 'low'))
  const sonnet = select('model', 'sonnet', ['haiku', 'sonnet'])
  view.rerender({ model: sonnet, options: NO_OPTIONS, pending: PENDING })
  view.rerender({ model: sonnet, options: NO_OPTIONS, pending: NONE })
  expect(set).not.toHaveBeenCalled()
  const effort = select('effort', 'high', ['low', 'high'])
  view.rerender({ model: sonnet, options: [effort], pending: NONE })
  expect(set).toHaveBeenCalledWith(effort, 'low')
})

it("keeps a level waiting while the new model still lists the old model's levels", () => {
  const set = vi.fn()
  const haiku = select('model', 'haiku', ['haiku', 'sonnet'])
  const sonnet = select('model', 'sonnet', ['haiku', 'sonnet'])
  const view = renderHook(
    ({ model, options, pending }) => useDeferredLiveEffort(model, options, pending, set),
    { initialProps: { model: haiku, options: NO_OPTIONS, pending: NONE } }
  )
  act(() => view.result.current('sonnet', 'max'))
  view.rerender({
    model: sonnet,
    options: [select('effort', 'low', ['low', 'high'])],
    pending: NONE
  })
  expect(set).not.toHaveBeenCalled()
  const levels = select('effort', 'low', ['low', 'high', 'max'])
  view.rerender({ model: sonnet, options: [levels], pending: NONE })
  expect(set).toHaveBeenCalledWith(levels, 'max')
})

it('drops a level whose already-pending write is refused before a render sees it pending', () => {
  const set = vi.fn()
  const haiku = select('model', 'haiku', ['haiku', 'sonnet'])
  const view = renderHook(
    ({ model, options, pending }) => useDeferredLiveEffort(model, options, pending, set),
    { initialProps: { model: haiku, options: NO_OPTIONS, pending: NONE } }
  )
  act(() => view.result.current('sonnet', 'high', true))
  view.rerender({
    model: haiku,
    options: [select('effort', 'low', ['low', 'high'])],
    pending: NONE
  })
  const sonnet = select('model', 'sonnet', ['haiku', 'sonnet'])
  view.rerender({
    model: sonnet,
    options: [select('effort', 'low', ['low', 'high'])],
    pending: NONE
  })
  expect(set).not.toHaveBeenCalled()
})
