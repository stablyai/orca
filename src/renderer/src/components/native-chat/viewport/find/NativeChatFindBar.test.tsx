// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatFindResult } from '../../../../../../shared/native-chat/find/native-chat-session-find'
import { NativeChatFindBar } from './NativeChatFindBar'
import { NativeChatHostFindContext, type NativeChatHostFind } from './native-chat-host-find'

function Transcript({ search }: { search: NativeChatHostFind['search'] }) {
  const [query, setQuery] = useState('preview')
  const rootRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <NativeChatHostFindContext
      value={{
        search,
        items: [],
        liveItems: [],
        openAt: async () => false,
        returnToLive: () => {}
      }}
    >
      <div ref={rootRef}>
        <NativeChatFindBar
          isVisible
          find={{
            isOpen: true,
            query,
            setQuery,
            rootRef,
            barRef,
            inputRef,
            close: () => {},
            open: undefined,
            onKeyDownCapture: () => {},
            takeOpenFocus: () => false,
            isOpenedHere: () => true,
            revealMatch: () => {},
            revealRow: () => {}
          }}
        />
        <div data-native-chat-transcript-column="">
          <div data-native-chat-row-key="preview">A preview on screen</div>
        </div>
      </div>
    </NativeChatHostFindContext>
  )
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('clears a known count on host failure and ignores the canceled query on recovery', async () => {
  vi.useFakeTimers()
  const pending = Promise.withResolvers<NativeChatFindResult>()
  const search: NativeChatHostFind['search'] = async ({ query, index }) => {
    if (query === 'pending') {
      return pending.promise
    }
    if (index !== undefined || query === 'on screen') {
      throw new Error('Reader offline')
    }
    return { complete: true, totalMatches: 5, match: null, covered: [], before: 0 }
  }
  render(<Transcript search={search} />)
  await act(() => vi.advanceTimersByTimeAsync(100))
  expect(screen.getByText(/\/6$/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Previous match' }))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(screen.getByText('Chat search incomplete')).toBeTruthy()
  expect(screen.queryByText(/\/6$/)).toBeNull()

  const input = screen.getByRole('textbox', { name: 'Find in chat' })
  fireEvent.change(input, { target: { value: 'pending' } })
  await act(() => vi.advanceTimersByTimeAsync(100))
  fireEvent.change(input, { target: { value: 'preview' } })
  await act(() => {
    pending.reject(new Error('Canceled request finished late'))
    return vi.advanceTimersByTimeAsync(300)
  })
  expect(screen.queryByText('Chat search incomplete')).toBeNull()
  expect(screen.getByText(/\/6$/)).toBeTruthy()

  fireEvent.change(input, { target: { value: 'on screen' } })
  await act(() => vi.advanceTimersByTimeAsync(100))
  expect(screen.getByText('Chat search incomplete')).toBeTruthy()
  expect(screen.queryByText(/\/1$/)).toBeNull()
})
