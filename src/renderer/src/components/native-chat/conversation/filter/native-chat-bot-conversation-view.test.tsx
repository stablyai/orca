// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const STORAGE_KEY = 'orca.nativeChat.botConversationView'

async function load() {
  vi.resetModules()
  return import('./native-chat-bot-conversation-view')
}

function Show({ useView }: { useView: () => 'all' | 'mine' }): React.JSX.Element {
  return <output>{useView()}</output>
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('keeps a choice that could not be saved after every chat unmounts and another opens', async () => {
  const store = await load()
  const first = render(<Show useView={store.useNativeChatBotConversationView} />)
  expect(first.container.textContent).toBe('all')
  const real = localStorage
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => real.getItem(key),
    setItem: () => {
      throw new Error('blocked')
    }
  })
  act(() => store.setNativeChatBotConversationView('mine'))
  expect(first.container.textContent).toBe('mine')
  first.unmount()

  const second = render(<Show useView={store.useNativeChatBotConversationView} />)
  expect(second.container.textContent).toBe('mine')
})

it('re-reads the saved choice when a new subscription starts after every chat unmounted', async () => {
  const store = await load()
  const first = render(<Show useView={store.useNativeChatBotConversationView} />)
  expect(first.container.textContent).toBe('all')
  first.unmount()
  localStorage.setItem(STORAGE_KEY, 'mine')
  const second = render(<Show useView={store.useNativeChatBotConversationView} />)
  expect(second.container.textContent).toBe('mine')
})
