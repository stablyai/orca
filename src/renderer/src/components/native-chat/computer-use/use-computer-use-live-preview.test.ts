// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useComputerUseLivePreview } from './use-computer-use-live-preview'
import type {
  ComputerLivePreviewScope,
  ComputerLivePreviewState
} from '../../../../../shared/computer/computer-use-runtime-types'

const a = { appName: 'A', windowTitle: 'First', revision: 1, ageMs: 0 }
const b = { appName: 'B', windowTitle: 'Second', revision: 2, ageMs: 0 }
const display: ComputerLivePreviewState = {
  state: 'live',
  target: a,
  frame: { src: 'display-a', width: 100, height: 100 }
}

function mount(read: (frame: boolean) => Promise<ComputerLivePreviewState>) {
  vi.useFakeTimers()
  vi.stubGlobal('api', {
    runtime: {
      call: async ({ params }: { params: { frame?: boolean } }) => ({
        ok: true,
        result: await read(params.frame === true)
      })
    }
  })
  return renderHook(
    ({ active, scope }: { active: boolean; scope: ComputerLivePreviewScope | null }) =>
      useComputerUseLivePreview('chat', active, scope, active ? 100 : null),
    { initialProps: { active: true, scope: 'display' } }
  )
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('retiring freezes a matching frame but changing scope revokes it, even when its successor arrives late', async () => {
  const pending = Promise.withResolvers<ComputerLivePreviewState>()
  let next = Promise.resolve<ComputerLivePreviewState>(display)
  const hook = mount(async (frame) => (frame ? next : { state: 'live', target: a }))
  await act(async () => {})
  expect(hook.result.current.answer).toEqual(display)
  next = pending.promise
  await act(() => vi.advanceTimersByTimeAsync(300))
  hook.rerender({ active: false, scope: 'display' })
  expect(hook.result.current.answer).toEqual(display)
  hook.rerender({ active: false, scope: 'window' })
  expect(hook.result.current.answer).toBeNull()
  await act(async () => pending.resolve(display))
  hook.rerender({ active: false, scope: 'display' })
  await act(() => vi.advanceTimersByTimeAsync(10_000))
  expect(hook.result.current.answer).toBeNull()
})

it('metadata for B replaces A’s identity and revokes A’s pixels even if a hidden capture returns later', async () => {
  const pending = Promise.withResolvers<ComputerLivePreviewState>()
  let target = a
  let next = Promise.resolve<ComputerLivePreviewState>(display)
  const hook = mount(async (frame) => (frame ? next : { state: 'live', target }))
  await act(async () => {})
  expect(hook.result.current.answer).toEqual(display)
  next = pending.promise
  await act(() => vi.advanceTimersByTimeAsync(300))
  hook.rerender({ active: true, scope: null })
  target = b
  await act(() => vi.advanceTimersByTimeAsync(2_000))
  await act(async () => pending.resolve(display))
  expect(hook.result.current).toMatchObject({ target: b, answer: null, late: false })
})

it('a still-fresh click can mark a live frame but cannot replay across closing and reopening the same target', async () => {
  let at = 0
  const hook = mount(async (frame) => ({
    state: 'live',
    target: a,
    frame: frame
      ? { src: 'form', width: 400, height: 300, click: { x: 0.25, y: 0.5, at } }
      : undefined
  }))
  await act(async () => {})
  await act(() => vi.advanceTimersByTimeAsync(10))
  at = Date.now()
  await act(() => vi.advanceTimersByTimeAsync(300))
  expect(hook.result.current.answer).toMatchObject({ frame: { click: { x: 0.25, y: 0.5, at } } })
  hook.rerender({ active: true, scope: null })
  hook.rerender({ active: true, scope: 'display' })
  await act(async () => {})
  expect(hook.result.current.answer).toMatchObject({ frame: { src: 'form', click: undefined } })
})
