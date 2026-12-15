// @vitest-environment happy-dom
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { create, type StoreApi, type UseBoundStore } from 'zustand'

type NoticeState = 'notice-pending' | 'done' | undefined
type FakeStore = {
  settings: { terminalAttentionDeprecationNotice?: NoticeState } | null
  updateSettings: (patch: { terminalAttentionDeprecationNotice: NoticeState }) => Promise<void>
}

const mocks = vi.hoisted(() => ({ custom: vi.fn(), dismiss: vi.fn() }))
vi.mock('sonner', () => ({ toast: { custom: mocks.custom, dismiss: mocks.dismiss } }))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))
type FakeBoundStore = UseBoundStore<StoreApi<FakeStore>>
const store = vi.hoisted(() => {
  const holder: { current: FakeBoundStore | null } = { current: null }
  return holder
})
function currentStore(): FakeBoundStore {
  if (!store.current) {
    throw new Error('seed() the store before rendering')
  }
  return store.current
}
vi.mock('@/store', () => ({
  useAppStore: Object.assign(
    (selector: (state: FakeStore) => unknown) => currentStore()(selector),
    {
      getState: () => currentStore().getState(),
      subscribe: (listener: () => void) => currentStore().subscribe(listener)
    }
  )
}))

const { useTerminalAttentionDeprecationNotice } =
  await import('./terminal-attention-deprecation-notice')

function seed(notice: NoticeState) {
  const updateSettings = vi.fn(
    async (patch: { terminalAttentionDeprecationNotice: NoticeState }) => {
      useFake.setState((state) => ({ settings: { ...state.settings, ...patch } }))
    }
  )
  const useFake = create<FakeStore>(() => ({
    settings: { terminalAttentionDeprecationNotice: notice },
    updateSettings
  }))
  store.current = useFake
  return { updateSettings, useFake }
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

it('shows the notice once to an opted-in profile and marks it seen when shown', () => {
  const { updateSettings, useFake } = seed('notice-pending')
  const { rerender } = renderHook(({ ready }) => useTerminalAttentionDeprecationNotice(ready), {
    initialProps: { ready: true }
  })

  expect(mocks.custom).toHaveBeenCalledTimes(1)
  expect(mocks.custom.mock.calls[0]?.[1]).toMatchObject({
    id: 'terminal-attention-deprecated',
    duration: Infinity,
    dismissible: false
  })
  expect(updateSettings).toHaveBeenCalledWith({ terminalAttentionDeprecationNotice: 'done' })
  expect(useFake.getState().settings?.terminalAttentionDeprecationNotice).toBe('done')

  rerender({ ready: true })
  expect(mocks.custom).toHaveBeenCalledTimes(1)
  // Spending the flag must not close the toast the user is still reading.
  expect(mocks.dismiss).not.toHaveBeenCalled()
})

it('never shows it to a profile that did not opt in, or once it has been seen', () => {
  for (const notice of [undefined, 'done'] as const) {
    const { updateSettings } = seed(notice)
    renderHook(() => useTerminalAttentionDeprecationNotice(true))
    expect(mocks.custom).not.toHaveBeenCalled()
    expect(updateSettings).not.toHaveBeenCalled()
    cleanup()
  }
})

it('waits for persisted UI hydration before showing it', () => {
  const { updateSettings } = seed('notice-pending')
  const { rerender } = renderHook(({ ready }) => useTerminalAttentionDeprecationNotice(ready), {
    initialProps: { ready: false }
  })
  expect(mocks.custom).not.toHaveBeenCalled()
  expect(updateSettings).not.toHaveBeenCalled()

  rerender({ ready: true })
  expect(mocks.custom).toHaveBeenCalledTimes(1)
})

it('closes only when Got it is pressed', () => {
  seed('notice-pending')
  renderHook(() => useTerminalAttentionDeprecationNotice(true))
  const renderToast: (id: string) => React.ReactNode = mocks.custom.mock.calls[0]?.[0]
  render(<>{renderToast('terminal-attention-deprecated')}</>)
  expect(mocks.dismiss).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
  expect(mocks.dismiss).toHaveBeenCalledWith('terminal-attention-deprecated')
})
